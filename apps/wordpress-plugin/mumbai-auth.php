<?php
/**
 * Plugin Name: Mumbai Collection Auth
 * Description: Custom authentication API for Mumbai Collection React App.
 * Version: 2.0 (Production)
 * Author: Lalit
 */
if (!defined('ABSPATH')) {
    exit;
}

// In local development or internal Docker networks, allow WooCommerce REST API Basic Authentication over HTTP
add_filter('determine_current_user', function($user_id) {
    if (!empty($user_id) || is_ssl()) {
        return $user_id;
    }
    $has_consumer_key = !empty($_GET['consumer_key']) || !empty($_SERVER['PHP_AUTH_USER']);
    if ($has_consumer_key) {
        $_SERVER['HTTPS'] = 'on';
    }
    return $user_id;
}, 9);
/*
 * ─────────────────────────────────────────────
 * CONFIGURATION
 * ─────────────────────────────────────────────
 *
 * Add these two constants to your wp-config.php:
 *
 *   define('MUMBAI_INTERNAL_API_KEY', 'your-secret-key-here');
 *   define('MUMBAI_FRONTEND_URL',    'https://your-production-domain.com');
 *
 * DO NOT hardcode secrets in this plugin file.
 * ─────────────────────────────────────────────
 */
// Fail early if the internal API key is not configured
if (!defined('MUMBAI_INTERNAL_API_KEY') && !defined('MUMBAI_INTERNAL_API_KEY_FALLBACK')) {
    add_action('admin_notices', function () {
        echo '<div class="notice notice-error"><p><strong>Mumbai Collection Auth:</strong> '
           . 'MUMBAI_INTERNAL_API_KEY is not defined in wp-config.php. '
           . 'The plugin will not function until this is set.</p></div>';
    });
}
// Default frontend URL: environment-aware fallback (localhost for local dev, store apex for production)
if (!defined('MUMBAI_FRONTEND_URL')) {
    $host = isset($_SERVER['HTTP_HOST']) ? strtolower($_SERVER['HTTP_HOST']) : '';
    $is_local = in_array($host, ['localhost', '127.0.0.1', 'mumbai-collection.local'])
        || strpos($host, 'localhost:') === 0
        || strpos($host, '127.0.0.1:') === 0;
    define('MUMBAI_FRONTEND_URL', $is_local ? 'http://localhost:5173' : 'https://mumbaicollection.in');
}
// Maximum failed login attempts before lockout (10 attempts combined with progressive delay to avoid easy victim DoS)
if (!defined('MUMBAI_MAX_LOGIN_ATTEMPTS')) {
    define('MUMBAI_MAX_LOGIN_ATTEMPTS', 10);
}
// Lockout duration in seconds (15 minutes)
if (!defined('MUMBAI_LOCKOUT_DURATION')) {
    define('MUMBAI_LOCKOUT_DURATION', 15 * MINUTE_IN_SECONDS);
}

// Production Hardening: Ensure file editing is disabled in WordPress
if (!defined('DISALLOW_FILE_EDIT')) {
    define('DISALLOW_FILE_EDIT', true);
}

// Production Hardening: Warn if WP_DEBUG is enabled
if (defined('WP_DEBUG') && WP_DEBUG) {
    add_action('admin_notices', function () {
        echo '<div class="notice notice-warning is-dismissible"><p><strong>Mumbai Collection Security Notice:</strong> '
           . 'WP_DEBUG is enabled. Ensure WP_DEBUG is set to false in wp-config.php for production deployments.</p></div>';
    });
}

// Production Hardening: Disable XML-RPC pingbacks and brute-force vector
add_filter('xmlrpc_enabled', '__return_false');

// Production Hardening: Restrict default WordPress REST user enumeration to administrators
add_filter('rest_endpoints', function ($endpoints) {
    if (isset($endpoints['/wp/v2/users']) && (!function_exists('current_user_can') || !current_user_can('manage_options'))) {
        unset($endpoints['/wp/v2/users']);
    }
    if (isset($endpoints['/wp/v2/users/(?P<id>[\d]+)']) && (!function_exists('current_user_can') || !current_user_can('manage_options'))) {
        unset($endpoints['/wp/v2/users/(?P<id>[\d]+)']);
    }
    return $endpoints;
});

// WooCommerce High-Performance Order Storage (HPOS) Compatibility Declaration
add_action('before_woocommerce_init', function () {
    if (class_exists(\Automattic\WooCommerce\Utilities\FeaturesUtil::class)) {
        \Automattic\WooCommerce\Utilities\FeaturesUtil::declare_compatibility('custom_order_tables', __FILE__, true);
    }
});
/*
 * ─────────────────────────────────────────────
 * HELPER: Conditional debug logging
 * ─────────────────────────────────────────────
 * Only logs when WP_DEBUG is true.
 * NEVER logs sensitive data (tokens, cookies, keys).
 */
function mumbai_log($message) {
    if (defined('WP_DEBUG') && WP_DEBUG) {
        error_log('[Mumbai Auth] ' . $message);
    }
}

/**
 * Check if the internal server API key is configured.
 */
function mumbai_has_internal_key_configured()
{
    return (defined('MUMBAI_INTERNAL_API_KEY') && constant('MUMBAI_INTERNAL_API_KEY') !== '') ||
           (defined('MUMBAI_INTERNAL_API_KEY_FALLBACK') && constant('MUMBAI_INTERNAL_API_KEY_FALLBACK') !== '');
}

/**
 * Validate internal API key with support for zero-downtime rotation.
 * Checks primary key (MUMBAI_INTERNAL_API_KEY) and optional fallback key (MUMBAI_INTERNAL_API_KEY_FALLBACK).
 * Also supports comma-separated keys in either constant.
 */
function mumbai_is_valid_internal_key($api_key)
{
    if (empty($api_key) || !is_string($api_key)) {
        return false;
    }

    $valid_keys = [];
    if (defined('MUMBAI_INTERNAL_API_KEY') && constant('MUMBAI_INTERNAL_API_KEY')) {
        foreach (explode(',', constant('MUMBAI_INTERNAL_API_KEY')) as $k) {
            $trimmed = trim($k);
            if ($trimmed !== '') {
                $valid_keys[] = $trimmed;
            }
        }
    }
    if (defined('MUMBAI_INTERNAL_API_KEY_FALLBACK') && constant('MUMBAI_INTERNAL_API_KEY_FALLBACK')) {
        foreach (explode(',', constant('MUMBAI_INTERNAL_API_KEY_FALLBACK')) as $k) {
            $trimmed = trim($k);
            if ($trimmed !== '') {
                $valid_keys[] = $trimmed;
            }
        }
    }

    if (empty($valid_keys)) {
        return false;
    }

    foreach ($valid_keys as $valid_key) {
        if ($valid_key === 'dev_internal_secret_change_me') {
            $env = function_exists('wp_get_environment_type') ? wp_get_environment_type() : 'production';
            if ($env === 'production' || (!defined('WP_DEBUG') || !WP_DEBUG)) {
                continue;
            }
        }
        if (hash_equals($valid_key, $api_key)) {
            return true;
        }
    }

    return false;
}

/*
 * ─────────────────────────────────────────────
 * HARDENING: DISABLE XML-RPC & PINGBACKS
 * ─────────────────────────────────────────────
 * Neutralize brute-force, reflection, and amplification attacks via xmlrpc.php.
 */
add_filter('xmlrpc_enabled', '__return_false');
add_filter('xmlrpc_methods', function () {
    return [];
});
add_filter('wp_headers', function ($headers) {
    unset($headers['X-Pingback']);
    return $headers;
});

/*
 * ─────────────────────────────────────────────
 * HARDENING: BLOCK PUBLIC USER ENUMERATION
 * ─────────────────────────────────────────────
 * Prohibit unauthenticated visitors and crawlers from enumerating users via
 * /wp-json/wp/v2/users or /?author=N while preserving access for trusted callers
 * (server internal key or authenticated users with list_users capability).
 */
add_filter('rest_pre_dispatch', function ($result, $server, $request) {
    if (!empty($result)) {
        return $result;
    }

    $route = $request->get_route();
    if (strpos($route, '/wp/v2/users') === 0) {
        $internal_key = $request->get_header('X-Mumbai-Internal-Key');
        $is_internal = function_exists('mumbai_is_valid_internal_key') && mumbai_is_valid_internal_key($internal_key);

        if (!$is_internal && !current_user_can('list_users')) {
            return new WP_Error(
                'rest_cannot_access',
                'User listing is restricted.',
                ['status' => rest_authorization_required_code()]
            );
        }
    }

    return $result;
}, 10, 3);

add_action('template_redirect', function () {
    if (is_author() && !is_admin()) {
        wp_safe_redirect(home_url(), 301);
        exit;
    }
});

/**
 * Ensure the 'employee' role exists in WordPress
 */
add_action('init', function () {
    if (!get_role('employee')) {
        add_role('employee', 'Employee', [
            'read'         => true,
            'edit_posts'   => false,
            'delete_posts' => false,
        ]);
    }
});

/**
 * Prevent non-administrative users (employees, customers)
 * from accessing the WordPress wp-admin dashboard directly.
 */
add_action('admin_init', function () {
    if (defined('DOING_AJAX') && DOING_AJAX) {
        return;
    }
    if (function_exists('wp_doing_cron') && wp_doing_cron()) {
        return;
    }
    $current_user = wp_get_current_user();
    if ($current_user && $current_user->exists()) {
        if (!in_array('administrator', (array) $current_user->roles, true)) {
            wp_safe_redirect(home_url('/'));
            exit;
        }
    }
});
/*
 * ─────────────────────────────────────────────
 * COOKIE-BASED USER DETECTION
 * ─────────────────────────────────────────────
 * Allows WordPress to identify the user when
 * Node.js forwards the logged_in cookie.
 */
add_filter('determine_current_user', function ($user_id) {
    if ($user_id) {
        return $user_id;
    }
    if (!defined('LOGGED_IN_COOKIE')) {
        return $user_id;
    }
    $cookie = $_COOKIE[LOGGED_IN_COOKIE] ?? '';
    if (!$cookie) {
        return $user_id;
    }
    $validated_user_id = wp_validate_auth_cookie(
        $cookie,
        'logged_in'
    );
    if (!$validated_user_id) {
        return $user_id;
    }

    // CSRF Protection (H6):
    // If this is a state-changing HTTP method (POST, PUT, PATCH, DELETE) from a browser
    // (i.e. not authenticated with the server-to-server internal API key),
    // require a valid WordPress REST nonce to prevent cross-site request forgery.
    $method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');
    $is_state_changing = in_array($method, ['POST', 'PUT', 'PATCH', 'DELETE'], true);

    if ($is_state_changing) {
        $internal_key = $_SERVER['HTTP_X_MUMBAI_INTERNAL_KEY'] ?? '';
        $is_internal = mumbai_is_valid_internal_key($internal_key);

        if (!$is_internal) {
            $nonce = $_SERVER['HTTP_X_WP_NONCE'] ?? ($_REQUEST['_wpnonce'] ?? '');
            if (!$nonce || !wp_verify_nonce($nonce, 'wp_rest')) {
                // Reject ambient cookie authentication on state-changing requests lacking valid nonce
                return $user_id;
            }
        }
    }

    return $validated_user_id;
});
/*
 * ─────────────────────────────────────────────
 * REST API ROUTES
 * ─────────────────────────────────────────────
 */
add_action('rest_api_init', function () {
    // Auth endpoints (Internal Node.js Express gateway only — require internal API key)
    register_rest_route('mumbai-auth/v1', '/login', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_login',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/register', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_register',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/forgot-password', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_forgot_password',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/reset-password', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_reset_password',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/logout', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_logout',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/sso', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_sso',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/me', [
        'methods'             => 'GET',
        'callback'            => 'mumbai_me',
        'permission_callback' => '__return_true',
    ]);
    
    // OTP Endpoints (Node.js only — require API key)
    register_rest_route('mumbai-auth/v1', '/otp/store', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_otp_store',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/otp/verify', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_otp_verify',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/otp/invalidate', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_otp_invalidate',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/otp/reset-password', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_otp_reset_password',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    // Payment Intent & Atomic Lock Endpoints (Internal Node.js only)
    register_rest_route('mumbai-auth/v1', '/payment-intent/store', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_payment_intent_store',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/payment-intent/refund-operation', [
        'methods' => 'POST', 'callback' => 'mumbai_payment_refund_operation',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/payment-intent/get', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_payment_intent_get',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/payment-intent/delete', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_payment_intent_delete',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/payment-intent/update-status', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_payment_intent_update_status',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/payment-intent/reconciliation-list', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_payment_intent_reconciliation_list',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/payment-intent/recovery-audit', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_payment_intent_recovery_audit',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/stock/reserve', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_reserve_checkout_stock',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/stock/release', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_release_checkout_stock',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/reconciliation/watermark', [
        'methods'             => ['GET', 'POST'],
        'callback'            => function (WP_REST_Request $request) {
            if ($request->get_method() === 'POST') {
                return mumbai_reconciliation_set_watermark($request);
            }
            return mumbai_reconciliation_get_watermark($request);
        },
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/webhook-event/store', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_webhook_event_store',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/webhook-event/update-status', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_webhook_event_update_status',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/webhook-events/orphans', [
        'methods'             => 'GET',
        'callback'            => 'mumbai_webhook_events_orphans',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/orders/by-razorpay-order-id', [
        'methods'             => ['GET', 'POST'],
        'callback'            => 'mumbai_find_order_by_razorpay_order_id',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/orders/finalize-payment', [
        'methods' => 'POST',
        'callback' => 'mumbai_create_paid_order_once',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/payment-intent/lock', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_payment_intent_lock',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/payment-intent/unlock', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_payment_intent_unlock',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/cart/clear', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_cart_clear',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    // Internal endpoints (Node.js only — require API key)
    register_rest_route('mumbai-auth/v1', '/addresses', [
        'methods'             => 'GET',
        'callback'            => 'mumbai_get_addresses',
        'permission_callback' => 'mumbai_internal_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/addresses', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_save_address',
        'permission_callback' => 'mumbai_internal_permission',
    ]);
    register_rest_route(
        'mumbai-auth/v1',
        '/addresses/(?P<id>[a-zA-Z0-9-]+)',
        [
            'methods'             => 'PUT',
            'callback'            => 'mumbai_update_address',
            'permission_callback' => 'mumbai_internal_permission',
        ]
    );
    register_rest_route(
        'mumbai-auth/v1',
        '/addresses/(?P<id>[a-zA-Z0-9-]+)',
        [
            'methods'             => 'DELETE',
            'callback'            => 'mumbai_delete_address',
            'permission_callback' => 'mumbai_internal_permission',
        ]
    );
    register_rest_route(
        'mumbai-auth/v1',
        '/profile/complete',
        [
            'methods'             => 'GET',
            'callback'            => 'mumbai_check_profile_complete',
            'permission_callback' => 'mumbai_internal_permission',
        ]
    );
    register_rest_route('mumbai-auth/v1', '/profile/accept-terms', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_accept_checkout_terms',
        'permission_callback' => 'mumbai_internal_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/profile', [
        'methods'             => 'GET',
        'callback'            => 'mumbai_get_profile',
        'permission_callback' => 'mumbai_internal_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/profile', [
        'methods'             => 'PUT',
        'callback'            => 'mumbai_save_profile',
        'permission_callback' => 'mumbai_internal_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/profile', [
        'methods'             => 'DELETE',
        'callback'            => 'mumbai_delete_account',
        'permission_callback' => 'mumbai_internal_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/check-phone', [
        'methods'             => 'GET',
        'callback'            => 'mumbai_check_phone_availability',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
      // Homepage banner endpoints
    register_rest_route('mumbai-auth/v1', '/banners', [
       'methods'             => 'GET',
       'callback'            => 'mumbai_get_banners',
       'permission_callback' => '__return_true',
    ]);

    register_rest_route('mumbai-auth/v1', '/banners', [
      'methods'             => ['PUT', 'POST'],
      'callback'            => 'mumbai_save_banners',
      'permission_callback' => 'mumbai_internal_server_permission',
    ]);

    // Store Operating Hours endpoints
    register_rest_route('mumbai-auth/v1', '/store-hours', [
       'methods'             => 'GET',
       'callback'            => 'mumbai_get_store_hours',
       'permission_callback' => '__return_true',
    ]);

    register_rest_route('mumbai-auth/v1', '/store-hours', [
      'methods'             => ['PUT', 'POST'],
      'callback'            => 'mumbai_save_store_hours',
      'permission_callback' => 'mumbai_internal_server_permission',
    ]);

    register_rest_route('mumbai-auth/v1', '/store-hours/clear-transient', [
      'methods'             => 'POST',
      'callback'            => function () {
          delete_transient('mumbai_store_hours');
          return rest_ensure_response(['success' => true, 'transient_deleted' => true]);
      },
      'permission_callback' => 'mumbai_internal_server_permission',
    ]);

    // Media Orphan Cleanup & Lifecycle Management endpoints (Internal Node.js only)
    register_rest_route('mumbai-auth/v1', '/media/upload', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_upload_media_attachment',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/media/track-pending', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_track_pending_media',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/media/mark-attached', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_mark_media_attached',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/media/delete-if-unreferenced', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_delete_media_if_unreferenced',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/media/cleanup-pending-orphans', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_cleanup_pending_orphans',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/admin/purge-test-products', [
        'methods'             => ['POST', 'GET'],
        'callback'            => 'mumbai_purge_seed_test_products',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/admin/ensure-core-categories', [
        'methods'             => ['POST', 'GET'],
        'callback'            => 'mumbai_ensure_core_categories',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);

    // Live Inventory Stock Counts (Internal Node.js only)
    register_rest_route('mumbai-auth/v1', '/products/stock-counts', [
        'methods'             => 'GET',
        'callback'            => 'mumbai_get_product_stock_counts',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/catalog/search', [
        'methods'             => 'GET',
        'callback'            => 'mumbai_catalog_search',
        'permission_callback' => 'mumbai_internal_server_permission',
        'args'                => [
            'q'        => ['required' => true, 'sanitize_callback' => 'sanitize_text_field'],
            'page'     => ['default' => 1, 'sanitize_callback' => 'absint'],
            'per_page' => ['default' => 20, 'sanitize_callback' => 'absint'],
        ],
    ]);
    register_rest_route('mumbai-auth/v1', '/catalog/index-feed', [
        'methods'             => 'GET',
        'callback'            => 'mumbai_catalog_index_feed',
        'permission_callback' => 'mumbai_internal_server_permission',
        'args'                => [
            'page'     => ['default' => 1, 'sanitize_callback' => 'absint'],
            'per_page' => ['default' => 2000, 'sanitize_callback' => 'absint'],
        ],
    ]);
    register_rest_route('mumbai-auth/v1', '/catalog/products/(?P<id>\d+)/review-summary', [
        'methods'             => 'GET',
        'callback'            => 'mumbai_catalog_review_summary',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/catalog/products/(?P<id>\d+)/review-exists', [
        'methods'             => 'GET',
        'callback'            => 'mumbai_catalog_review_exists',
        'permission_callback' => 'mumbai_internal_server_permission',
        'args'                => [
            'email' => ['required' => true, 'sanitize_callback' => 'sanitize_email'],
        ],
    ]);

    // Employee Access & Allowlist Management (Internal Node.js only)
    register_rest_route('mumbai-auth/v1', '/admin/employees', [
        'methods'             => 'GET',
        'callback'            => 'mumbai_admin_get_employees',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/admin/employees/access', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_admin_request_employee_access',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/admin/employees/invitation', [
        'methods'             => 'DELETE',
        'callback'            => 'mumbai_admin_remove_employee_invitation',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/admin/employees/approve', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_admin_approve_employee',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/admin/employees/reject', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_admin_reject_employee',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/admin/employees/status', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_admin_update_employee_status',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/admin/employees/archive', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_admin_archive_employee',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/admin/employees/revoke-sessions', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_admin_revoke_employee_sessions',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);

    // Customer Directory Management (Internal Node.js only)
    register_rest_route('mumbai-auth/v1', '/admin/customers', [
        'methods'             => 'GET',
        'callback'            => 'mumbai_admin_get_customers',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/admin/customer-suggestions', [
        'methods' => 'GET',
        'callback' => 'mumbai_admin_customer_suggestions',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/admin/customers/(?P<id>\d+)/orders', [
        'methods'             => 'GET',
        'callback'            => 'mumbai_admin_get_customer_orders',
        'permission_callback' => 'mumbai_internal_server_permission',
        'args'                => [
            'id'       => [
                'validate_callback' => function ($param) {
                    return is_numeric($param);
                },
                'sanitize_callback' => 'absint',
            ],
            'page'     => ['default' => 1, 'sanitize_callback' => 'absint'],
            'per_page' => ['default' => 10, 'sanitize_callback' => 'absint'],
        ],
    ]);
    register_rest_route('mumbai-auth/v1', '/admin/customers/(?P<id>\d+)/payments', [
        'methods'             => 'GET',
        'callback'            => 'mumbai_admin_get_customer_payments',
        'permission_callback' => 'mumbai_internal_server_permission',
        'args'                => [
            'id' => [
                'validate_callback' => function ($param) {
                    return is_numeric($param);
                },
                'sanitize_callback' => 'absint',
            ],
        ],
    ]);
    register_rest_route('mumbai-auth/v1', '/admin/payments/lookup', [
        'methods'             => 'GET',
        'callback'            => 'mumbai_admin_lookup_payment_reference',
        'permission_callback' => 'mumbai_internal_server_permission',
        'args'                => [
            'ref' => ['sanitize_callback' => 'sanitize_text_field'],
        ],
    ]);
    register_rest_route('mumbai-auth/v1', '/employee/orders', [
        'methods'             => 'GET',
        'callback'            => 'mumbai_employee_get_orders',
        'permission_callback' => 'mumbai_internal_server_permission',
        'args'                => [
            'status'      => ['sanitize_callback' => 'sanitize_key'],
            'location'    => ['sanitize_callback' => 'sanitize_key'],
            'page'        => ['default' => 1, 'sanitize_callback' => 'absint'],
            'per_page'    => ['default' => 20, 'sanitize_callback' => 'absint'],
            'after'       => ['sanitize_callback' => 'sanitize_text_field'],
            'before'      => ['sanitize_callback' => 'sanitize_text_field'],
            'date_basis'  => ['sanitize_callback' => 'sanitize_key'],
            'search'      => ['sanitize_callback' => 'sanitize_text_field'],
            'mode'        => ['sanitize_callback' => 'sanitize_key'],
            'cursor'      => ['sanitize_callback' => 'sanitize_text_field'],
            'cursor_date' => ['sanitize_callback' => 'sanitize_text_field'],
            'cursor_id'   => ['sanitize_callback' => 'absint'],
        ],
    ]);
    register_rest_route('mumbai-auth/v1', '/employee/orders/summary', [
        'methods'             => 'GET',
        'callback'            => 'mumbai_employee_get_order_summary',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);

    register_rest_route('mumbai-auth/v1', '/staff/orders/(?P<id>\d+)/status', [
        'methods' => 'POST', 'callback' => 'mumbai_staff_update_order_status',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/internal/orders/(?P<id>\d+)/reconcile-payment', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_internal_reconcile_order_payment',
        'permission_callback' => 'mumbai_internal_server_permission',
        'args'                => [
            'id' => [
                'validate_callback' => function ($param) {
                    return is_numeric($param);
                },
                'sanitize_callback' => 'absint',
            ],
        ],
    ]);
    register_rest_route('mumbai-auth/v1', '/internal/orders/(?P<id>\d+)/sync-refund', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_internal_sync_order_refund',
        'permission_callback' => 'mumbai_internal_server_permission',
        'args'                => [
            'id' => [
                'validate_callback' => function ($param) {
                    return is_numeric($param);
                },
                'sanitize_callback' => 'absint',
            ],
        ],
    ]);
    register_rest_route('mumbai-auth/v1', '/internal/orders/unfulfilled-razorpay', [
        'methods'             => 'GET',
        'callback'            => 'mumbai_internal_list_unfulfilled_razorpay_orders',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/staff/products/(?P<id>\d+)/adjust', [
        'methods' => 'POST', 'callback' => 'mumbai_staff_adjust_product',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/staff/orders/(?P<id>\d+)/delivery-review', [
        'methods' => 'POST', 'callback' => 'mumbai_resolve_order_delivery_review',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/staff/products/create-operation', [
        'methods' => 'POST', 'callback' => 'mumbai_product_create_operation',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);

    // Analytics Summary & Customer LTV Aggregations (Internal Node.js only)
    register_rest_route('mumbai-auth/v1', '/admin/analytics-summary', [
        'methods'             => 'GET',
        'callback'            => 'mumbai_admin_get_analytics_summary',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/admin/analytics-report', [
        'methods'             => 'GET',
        'callback'            => 'mumbai_admin_get_analytics_report',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);

    // Customer Suspension Management (Internal Node.js only)
    register_rest_route('mumbai-auth/v1', '/admin/customer-suspension/lookup', [
        'methods'             => 'GET',
        'callback'            => 'mumbai_admin_customer_suspension_lookup',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/internal/customer-suspension/(?P<id>\d+)', [
        'methods' => 'GET',
        'permission_callback' => 'mumbai_internal_server_permission',
        'callback' => function ($request) {
            $id = absint($request->get_param('id'));
            if (!$id || !get_userdata($id)) return new WP_Error('customer_not_found', 'Customer not found.', ['status' => 404]);
            clean_user_cache($id);
            return rest_ensure_response([
                'is_suspended' => mumbai_is_customer_suspended($id),
                'terms_required' => mumbai_checkout_terms_required($id),
            ]);
        },
    ]);
    register_rest_route('mumbai-auth/v1', '/admin/customer-suspension/suspend', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_admin_customer_suspension_suspend',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
    register_rest_route('mumbai-auth/v1', '/admin/customer-suspension/unsuspend', [
        'methods'             => 'POST',
        'callback'            => 'mumbai_admin_customer_suspension_unsuspend',
        'permission_callback' => 'mumbai_internal_server_permission',
    ]);
});

/**
 * ─────────────────────────────────────────────
 * SESSION LOCKING & MONOTONIC VERSION BINDING
 * ─────────────────────────────────────────────
 * Serializes session token issuance and all-device revocation
 * using MySQL GET_LOCK to prevent concurrency races.
 */
function mumbai_with_user_session_lock($user_id, callable $callback) {
    global $wpdb;
    $user_id = absint($user_id);
    if (!$user_id) {
        return new WP_Error('invalid_user', 'Valid User ID required.', ['status' => 400]);
    }
    $has_db = !empty($wpdb) && method_exists($wpdb, 'get_var');
    $lock_name = 'mumbai_sess_lock_' . $user_id;
    $got_lock = false;
    if ($has_db) {
        $got_lock = (int) $wpdb->get_var($wpdb->prepare("SELECT GET_LOCK(%s, 10)", $lock_name)) === 1;
        if (!$got_lock) {
            return new WP_Error('session_lock_busy', 'Session update in progress, please retry.', ['status' => 429]);
        }
    }
    try {
        return $callback();
    } finally {
        if ($got_lock && $has_db) {
            $wpdb->query($wpdb->prepare("SELECT RELEASE_LOCK(%s)", $lock_name));
        }
    }
}

function mumbai_normalize_session_panel($panel) {
    $value = is_string($panel) ? strtolower(trim($panel)) : '';
    return in_array($value, ['customer', 'admin', 'employee'], true) ? $value : null;
}

/**
 * Creates a session token bound to the current authoritative user session version
 * and optional panel context ('customer' | 'admin' | 'employee').
 * Requires being called inside or with mumbai_with_user_session_lock.
 */
function mumbai_create_versioned_session_token($user_id, $expiration, $panel = null) {
    if (function_exists('wp_cache_delete')) {
        wp_cache_delete($user_id, 'user_meta');
    }
    $normalized_panel = mumbai_normalize_session_panel($panel);
    $manager = WP_Session_Tokens::get_instance($user_id);
    $raw = get_user_meta($user_id, '_mumbai_session_version', true);
    $version = ($raw !== '' && $raw !== false && $raw !== null) ? max(1, (int) $raw) : 1;
    if ($raw === '' || $raw === false || $raw === null) {
        update_user_meta($user_id, '_mumbai_session_version', $version);
    }
    $token = $manager->create($expiration);
    if (!$token) {
        throw new \RuntimeException('Failed to create WordPress session token.');
    }
    $session = $manager->get($token);
    if (!is_array($session)) {
        throw new \RuntimeException('Session token not found immediately after creation.');
    }
    $session['version'] = (int) $version;
    if ($normalized_panel !== null) {
        $session['panel'] = $normalized_panel;
    }
    $manager->update($token, $session);

    // Verify storage
    $verify = $manager->get($token);
    if (!is_array($verify) || !isset($verify['version']) || (int) $verify['version'] !== $version) {
        throw new \RuntimeException('Failed to bind authoritative session version to WordPress token.');
    }
    if ($normalized_panel !== null && (($verify['panel'] ?? null) !== $normalized_panel)) {
        throw new \RuntimeException('Failed to bind authoritative panel to WordPress token.');
    }

    return [
        'token'   => $token,
        'version' => $version,
        'panel'   => $normalized_panel,
    ];
}

/**
 * Monotonically increments the user's session version and destroys all active sessions.
 * Returns the new version.
 */
/**
 * Revokes all active sessions for a user while the caller already holds
 * mumbai_with_user_session_lock($user_id).
 */
function mumbai_revoke_all_user_sessions_locked($user_id) {
    if (function_exists('wp_cache_delete')) {
        wp_cache_delete($user_id, 'user_meta');
    }
    $raw = get_user_meta($user_id, '_mumbai_session_version', true);
    $current = ($raw !== '' && $raw !== false && $raw !== null) ? (int) $raw : 0;
    $new_version = max(1, $current) + 1;

    update_user_meta($user_id, '_mumbai_session_version', $new_version);
    $saved_ver = (int) get_user_meta($user_id, '_mumbai_session_version', true);
    if ($saved_ver !== $new_version) {
        throw new \RuntimeException("Failed to persist updated session version {$new_version} for user {$user_id}");
    }

    // Destroy all existing tokens in WordPress
    WP_Session_Tokens::get_instance($user_id)->destroy_all();

    mumbai_log("All sessions revoked for user {$user_id}. Version advanced to {$new_version}.");

    return $new_version;
}

function mumbai_revoke_all_user_sessions($user_id) {
    return mumbai_with_user_session_lock($user_id, function () use ($user_id) {
        return mumbai_revoke_all_user_sessions_locked($user_id);
    });
}
/*
 * ─────────────────────────────────────────────
 * LOGIN
 * ─────────────────────────────────────────────
 * Includes brute-force protection:
 * - Node applies distributed IP and identifier/IP rate limits before this endpoint
 * - WordPress applies a fixed delay and records failures for monitoring
 * - Successful login resets the counter
 *
 * Do not hard-lock an account based only on its email: an unauthenticated
 * attacker could otherwise deny service to a known customer or staff account.
 */
function mumbai_login(WP_REST_Request $request)
{
    $email    = sanitize_email($request->get_param('email'));
    $password = $request->get_param('password');
    $panel    = mumbai_normalize_session_panel($request->get_param('panel') ?? '');
    if (!$email || !$password) {
        return new WP_Error(
            'missing_fields',
            'Email and password are required.',
            ['status' => 400]
        );
    }
    $user = get_user_by('email', $email);
    if (!$user) {
        $user = get_user_by('login', $email);
    }
    if (!$user || mumbai_is_google_only_account($user)) {
        // Equalize response timing with valid accounts to prevent timing enumeration
        $dummy_hash = '$P$B71VqT0EaKz.w6m0/5Q6Gz2sC/l0Bq.';
        wp_check_password($password, $dummy_hash);
        usleep(500000);
        return new WP_Error(
            'login_failed',
            'Invalid email or password.',
            ['status' => 401]
        );
    }
    /* Failure history is retained for monitoring, not as an account lock. */
    $failed_attempts = (int) get_user_meta($user->ID, '_mumbai_failed_logins', true);
    /*
     * Authenticate credentials without creating an implicit WordPress session.
     * The BFF requires one explicitly bounded token, created below; wp_signon()
     * would create an additional remembered session before that token exists.
     */
    $signon = wp_authenticate($user->user_login, $password);
    if (is_wp_error($signon)) {
        /*
         * Progressive delay to throttle automated brute-force attacks (500ms)
         */
        usleep(500000);

        /*
         * Increment failed login counter
         */
        $failed_attempts = (int) get_user_meta($user->ID, '_mumbai_failed_logins', true);
        $failed_attempts = min($failed_attempts + 1, 1000000);
        update_user_meta($user->ID, '_mumbai_failed_logins', $failed_attempts);
        if ($failed_attempts === MUMBAI_MAX_LOGIN_ATTEMPTS || $failed_attempts % 25 === 0) {
            mumbai_log("Repeated failed password logins recorded for user {$user->ID}: {$failed_attempts} attempts.");
        }
        return new WP_Error(
            'login_failed',
            'Invalid email or password.',
            ['status' => 401]
        );
    }
    /*
     * Create ONE session token and use it everywhere.
     * Re-verify password, account type, panel eligibility, and role-derived
     * expiration inside the shared per-user session lock so deactivation or
     * role demotion cannot race ahead of minting or leak pre-lock roles.
     */
    try {
        $session_data = mumbai_with_user_session_lock($signon->ID, function () use ($signon, $password, $panel) {
            if (function_exists('clean_user_cache')) {
                clean_user_cache($signon->ID);
            }
            $current_user = get_userdata($signon->ID);
            if (
                !$current_user ||
                mumbai_is_google_only_account($current_user) ||
                !wp_check_password($password, $current_user->user_pass, $signon->ID)
            ) {
                return new WP_Error('login_failed', 'Invalid email or password.', ['status' => 401]);
            }

            $user_roles = array_values((array) $current_user->roles);
            $is_staff = !empty(array_intersect(['administrator', 'employee', 'shop_manager'], $user_roles));
            if ($panel === 'admin' && !in_array('administrator', $user_roles, true)) {
                return new WP_Error('panel_forbidden', 'Access denied: Administrator privileges required.', ['status' => 403]);
            }
            if ($panel === 'employee' && !$is_staff) {
                return new WP_Error('panel_forbidden', 'Access denied: Staff privileges required.', ['status' => 403]);
            }
            if ($panel === 'customer' && $is_staff) {
                return new WP_Error('panel_forbidden', 'Access denied: Please use a customer account for the storefront.', ['status' => 403]);
            }

            $locked_expiration = time() + ($is_staff ? (12 * HOUR_IN_SECONDS) : (30 * DAY_IN_SECONDS));
            $minted = mumbai_create_versioned_session_token($current_user->ID, $locked_expiration, $panel);
            $minted['user'] = $current_user;
            $minted['roles'] = $user_roles;
            $minted['expiration'] = $locked_expiration;
            return $minted;
        });
        if (is_wp_error($session_data)) {
            return $session_data;
        }
        $session_token = $session_data['token'];
        $session_version = (int) $session_data['version'];
        $session_panel = $session_data['panel'] ?? $panel;
        $locked_user = $session_data['user'] ?? $signon;
        $locked_roles = $session_data['roles'] ?? array_values((array) $locked_user->roles);
        $expiration = (int) ($session_data['expiration'] ?? (time() + (12 * HOUR_IN_SECONDS)));
    } catch (\Throwable $e) {
        mumbai_log("Login session token generation failed: " . $e->getMessage());
        return new WP_Error('session_error', 'Unable to establish secure session.', ['status' => 500]);
    }

    /*
     * Locked login succeeded — now clear failed attempt counters and mark custom password.
     */
    delete_user_meta($locked_user->ID, '_mumbai_failed_logins');
    delete_user_meta($locked_user->ID, '_mumbai_lockout_until');
    update_user_meta($locked_user->ID, '_mumbai_has_custom_password', true);
    wp_set_current_user($locked_user->ID);

    /*
     * Set WordPress authentication cookie
     * using the same session token.
     */
    wp_set_auth_cookie(
        $locked_user->ID,
        true,
        is_ssl(),
        $session_token
    );
    do_action('wp_login', $locked_user->user_login, $locked_user);
    /*
     * Generate the exact logged-in cookie that
     * our Node backend will send back to WordPress.
     */
    $logged_in_cookie = wp_generate_auth_cookie(
        $locked_user->ID,
        $expiration,
        'logged_in',
        $session_token
    );
    /*
     * Make WordPress aware of this cookie during
     * the current request so wp_create_nonce()
     * uses the SAME session token.
     */
    $_COOKIE[LOGGED_IN_COOKIE] = $logged_in_cookie;
    /*
     * Generate REST nonce tied to the same session.
     */
    $rest_nonce = wp_create_nonce('wp_rest');
    mumbai_log("User {$locked_user->ID} logged in successfully with session version {$session_version}.");
    return [
        'success'     => true,
        'message'     => 'Login successful.',
        'user'        => [
            'id'       => $locked_user->ID,
            'name'     => $locked_user->display_name,
            'email'    => $locked_user->user_email,
            'username' => $locked_user->user_login,
            'roles'    => $locked_roles,
            'is_google_user' => (bool) get_user_meta($locked_user->ID, '_google_sub', true),
            'has_usable_password' => true,
            'is_suspended' => function_exists('mumbai_is_customer_suspended') && mumbai_is_customer_suspended($locked_user->ID),
        ],
        'session'     => $logged_in_cookie,
        'cookie_name' => LOGGED_IN_COOKIE,
        'rest_nonce'  => $rest_nonce,
        'expires_at'      => $expiration,
        'server_now'      => time(),
        'session_version' => $session_version,
        'session_panel'   => $session_panel,
    ];
}
/**
 * Returns true if the account has staff/admin privileges and must not use
 * customer-only storefront recovery, SSO, or self-deletion flows.
 */
function mumbai_is_privileged_account($user)
{
    if (!$user || empty($user->ID)) {
        return false;
    }
    $roles = (array) $user->roles;
    if (
        (function_exists('user_can') && user_can($user->ID, 'manage_options')) ||
        (function_exists('is_super_admin') && is_super_admin($user->ID)) ||
        !empty(array_intersect(['administrator', 'employee', 'shop_manager'], $roles))
    ) {
        return true;
    }
    return false;
}

/**
 * Returns true if the account was created via Google SSO without a separate
 * store password. Google-only accounts sign in exclusively with Google and
 * cannot set or reset a store password.
 */
function mumbai_is_google_only_account($user)
{
    if (!$user || empty($user->ID)) {
        return false;
    }
    if (!(bool) get_user_meta($user->ID, '_google_sub', true)) {
        return false;
    }
    return !(bool) get_user_meta($user->ID, '_mumbai_has_custom_password', true);
}

/**
 * Returns the monotonic credential version for a user. Incremented on every
 * password change so any proof issued prior to a password change is rejected.
 */
function mumbai_get_credential_version($user_id)
{
    $user_id = (int) $user_id;
    if ($user_id <= 0) {
        return 0;
    }
    if (function_exists('wp_cache_delete')) {
        wp_cache_delete($user_id, 'user_meta');
    }
    return max(0, (int) get_user_meta($user_id, '_mumbai_credential_version', true));
}

/**
 * Revokes all outstanding password recovery credentials (legacy email-link
 * reset tokens, OTP-verified reset tokens, and pending reset OTPs) for a user
 * and advances the credential version when credentials changed.
 */
function mumbai_clear_all_password_recovery_credentials($user_id, $advance_version = true)
{
    $user_id = (int) $user_id;
    if ($user_id <= 0) {
        return;
    }
    if ($advance_version) {
        $next_version = mumbai_get_credential_version($user_id) + 1;
        update_user_meta($user_id, '_mumbai_credential_version', $next_version);
    }
    delete_user_meta($user_id, '_mumbai_reset_token');
    delete_user_meta($user_id, '_mumbai_reset_expires');
    delete_user_meta($user_id, '_mumbai_reset_token_cred_ver');
    delete_user_meta($user_id, '_mumbai_reset_auth_token');
    delete_user_meta($user_id, '_mumbai_reset_auth_expires');
    delete_user_meta($user_id, '_mumbai_reset_auth_cred_ver');
    delete_user_meta($user_id, '_mumbai_otp_hash');
    delete_user_meta($user_id, '_mumbai_otp_expires');
    delete_user_meta($user_id, '_mumbai_otp_attempts');
    delete_user_meta($user_id, '_mumbai_otp_purpose');
    delete_user_meta($user_id, '_mumbai_otp_pending_phone');
    delete_user_meta($user_id, '_mumbai_otp_cred_ver');
}

/*
 * ─────────────────────────────────────────────
 * SSO LOGIN / REGISTER (INTERNAL ONLY)
 * ─────────────────────────────────────────────
 * Forwards a pre-verified SSO user (e.g. Google)
 * to WordPress, creating a session.
 */
// Match ACCOUNT_TERMS_VERSION in the customer storefront.
const MUMBAI_SIGNUP_TERMS_VERSION = '2026-12-03';

function mumbai_require_signup_terms(WP_REST_Request $request) {
    if ($request->get_param('terms_version') === MUMBAI_SIGNUP_TERMS_VERSION) {
        return true;
    }

    return new WP_Error(
        'terms_acceptance_required',
        'Please review and accept the current Terms & Conditions to create an account.',
        ['status' => 409]
    );
}

function mumbai_record_signup_terms($user_id) {
    if (add_user_meta($user_id, '_mumbai_terms_acceptance', [
        'version' => MUMBAI_SIGNUP_TERMS_VERSION,
        'accepted_at' => gmdate(DATE_ATOM),
    ], true)) {
        return true;
    }

    if (!function_exists('wp_delete_user')) {
        require_once ABSPATH . 'wp-admin/includes/user.php';
    }
    if (!wp_delete_user($user_id)) {
        mumbai_log("Could not roll back signup without stored Terms acceptance for user {$user_id}.");
    }
    return new WP_Error('terms_acceptance_unavailable', 'Could not save your Terms acceptance. Please try again.', ['status' => 503]);
}

// Only accounts created with deferred Google signup need the checkout prompt.
// Existing accounts without a historical acceptance record remain unaffected.
function mumbai_checkout_terms_required($user_id) {
    if (get_user_meta($user_id, '_mumbai_checkout_terms_pending', true) !== '1') return false;
    $acceptance = get_user_meta($user_id, '_mumbai_terms_acceptance', true);
    return !is_array($acceptance) || empty($acceptance['version']) || empty($acceptance['accepted_at']);
}

function mumbai_accept_checkout_terms(WP_REST_Request $request) {
    $user_id = absint($request->get_header('X-Mumbai-User-ID'));
    if (!$user_id || !get_userdata($user_id)) {
        return new WP_Error('missing_user_id', 'User not found.', ['status' => 401]);
    }
    if ($request->get_param('accepted') !== true || $request->get_param('terms_version') !== MUMBAI_SIGNUP_TERMS_VERSION) {
        return new WP_Error('terms_acceptance_required', 'Please accept the current Terms & Conditions.', ['status' => 400]);
    }
    if (mumbai_checkout_terms_required($user_id)) {
        add_user_meta($user_id, '_mumbai_terms_acceptance', [
            'version' => MUMBAI_SIGNUP_TERMS_VERSION,
            'accepted_at' => gmdate(DATE_ATOM),
        ], true);
        // A duplicate request is successful only if the first write actually persisted.
        if (mumbai_checkout_terms_required($user_id)) {
            return new WP_Error('terms_acceptance_unavailable', 'Could not save your acceptance. Please try again.', ['status' => 503]);
        }
    }
    return ['success' => true, 'terms_required' => false];
}

function mumbai_sso(WP_REST_Request $request)
{
    $email      = strtolower(sanitize_email($request->get_param('email')));
    $name       = sanitize_text_field($request->get_param('name'));
    $google_sub = sanitize_text_field($request->get_param('google_sub'));

    if (!$email || !$google_sub) {
        return new WP_Error('missing_data', 'Email and Google Sub are required for SSO.', ['status' => 400]);
    }

    $active_user_id = (int) $request->get_param('authenticated_user_id');
    if ($active_user_id > 0) {
        $active_user = get_user_by('id', $active_user_id);
        if (!$active_user || strtolower(sanitize_email($active_user->user_email)) !== $email) {
            return new WP_Error('sso_account_mismatch', 'Please choose the Google account matching your store account email.', ['status' => 409]);
        }
    }

    // Serialize account lookup, linking, and creation on the same normalized
    // email lock used by mumbai_register(). Released before acquiring the
    // per-user session lock below so MySQL/MariaDB locks are never nested.
    global $wpdb;
    $has_reg_lock = !empty($wpdb) && method_exists($wpdb, 'get_var');
    $reg_lock = 'mumbai_reg_' . md5(strtolower(trim($email)));
    if ($has_reg_lock && !(int) $wpdb->get_var($wpdb->prepare('SELECT GET_LOCK(%s, 5)', $reg_lock))) {
        return new WP_Error('registration_busy', 'Account setup is in progress. Please retry.', ['status' => 429]);
    }

    $user = null;
    $is_new_user = false;

    try {
        // 1. Try finding by Google Sub
        $users_by_sub = get_users([
            'meta_key'   => '_google_sub',
            'meta_value' => $google_sub,
            'number'     => 2,
            'fields'     => 'all',
        ]);

        // A Google identity must map to exactly one WordPress account. Do not guess
        // if old/corrupt metadata has attached the same identity to multiple users.
        if (count($users_by_sub) > 1) {
            return new WP_Error(
                'sso_identity_conflict',
                'This Google account is linked to more than one store account. Please contact support.',
                ['status' => 409]
            );
        }

        if (!empty($users_by_sub)) {
            $user = $users_by_sub[0];

            // The stable Google subject and the verified email must both identify
            // the same account. Never sign into an account when these disagree.
            $mapped_email = strtolower(sanitize_email($user->user_email));
            if (!$mapped_email || !hash_equals($mapped_email, $email)) {
                return new WP_Error(
                    'sso_identity_email_mismatch',
                    'The Google account does not match the email linked to this store account. Please contact support.',
                    ['status' => 403]
                );
            }

            if (mumbai_is_privileged_account($user)) {
                return new WP_Error(
                    'sso_linking_not_allowed',
                    'Google login is disabled for staff and administrator accounts. Please log in with your email and password.',
                    ['status' => 403]
                );
            }
        }

        // 2. Try finding by email (for first-time linking)
        if (!$user) {
            $candidate_user = get_user_by('email', $email);

            if ($candidate_user) {
                if (mumbai_is_privileged_account($candidate_user)) {
                    return new WP_Error(
                        'sso_linking_not_allowed',
                        'Google login is disabled for staff and administrator accounts. Please log in with your email and password.',
                        ['status' => 403]
                    );
                }

                // Never replace a different Google identity already linked to this
                // email account. Re-linking should require an explicit recovery flow.
                $existing_google_sub = (string) get_user_meta($candidate_user->ID, '_google_sub', true);
                if ($existing_google_sub !== '' && !hash_equals($existing_google_sub, $google_sub)) {
                    return new WP_Error(
                        'sso_account_already_linked',
                        'This store account is already linked to a different Google account. Please sign in another way or contact support.',
                        ['status' => 409]
                    );
                }

                // Enforce single sign-in method per account: email+password accounts
                // cannot be linked to Google Sign-In.
                if ($existing_google_sub === '') {
                    return new WP_Error(
                        'sso_email_uses_password',
                        'Please sign in with your email and password.',
                        ['status' => 409]
                    );
                }

                // Existing account already linked to this Google identity
                $user = $candidate_user;
            }
        }

        // 3. Create new user if no match found
        if (!$user) {
            $terms_version = $request->get_param('terms_version');
            $defer_terms = $terms_version === null || $terms_version === '';
            if (!$defer_terms) {
                $terms = mumbai_require_signup_terms($request);
                if (is_wp_error($terms)) return $terms;
            }
            $is_new_user = true;
            $email_prefix = current(explode('@', $email));
            $username = sanitize_user($email_prefix, true);
            if (empty($username)) {
                $username = 'sso_' . wp_generate_password(8, false, false);
            }
            $original_username = $username;
            $counter = 1;
            while (username_exists($username)) {
                $username = $original_username . $counter;
                $counter++;
            }

            $random_password = wp_generate_password(16, true, true);
            $user_id = wp_create_user($username, $random_password, $email);

            if (is_wp_error($user_id)) {
                return new WP_Error('registration_failed', $user_id->get_error_message(), ['status' => 500]);
            }
            if ($defer_terms) {
                if (!add_user_meta($user_id, '_mumbai_checkout_terms_pending', '1', true)) {
                    if (!function_exists('wp_delete_user')) require_once ABSPATH . 'wp-admin/includes/user.php';
                    wp_delete_user($user_id);
                    return new WP_Error('terms_acceptance_unavailable', 'Unable to create your account. Please try again.', ['status' => 503]);
                }
            } else {
                $terms = mumbai_record_signup_terms($user_id);
                if (is_wp_error($terms)) return $terms;
            }

            $wp_user = new WP_User($user_id);
            $wp_user->set_role('customer');

            wp_update_user([
                'ID'           => $user_id,
                'display_name' => $name ? $name : $username,
                'nickname'     => $name ? $name : $username,
            ]);

            $name_parts = preg_split('/\s+/', trim($name));
            $first_name = !empty($name_parts[0]) ? $name_parts[0] : '';
            $last_name  = count($name_parts) > 1 ? implode(' ', array_slice($name_parts, 1)) : '';
            if ($first_name) {
                update_user_meta($user_id, 'first_name', $first_name);
                update_user_meta($user_id, 'billing_first_name', $first_name);
            }
            if ($last_name) {
                update_user_meta($user_id, 'last_name', $last_name);
                update_user_meta($user_id, 'billing_last_name', $last_name);
            }

            update_user_meta($user_id, '_google_sub', $google_sub);
            update_user_meta($user_id, '_mumbai_has_custom_password', '0');
            mumbai_sync_customer_search_index($user_id);

            $user = get_user_by('id', $user_id);
            mumbai_log("New user registered via SSO: {$user_id}");
        }

        // Verify the Google subject metadata is durably persisted before issuing a session
        if (!$user) {
            return new WP_Error('sso_user_missing', 'Unable to load store account after Google sign-in.', ['status' => 500]);
        }
        if (function_exists('wp_cache_delete')) {
            wp_cache_delete($user->ID, 'user_meta');
        }
        $persisted_sub = (string) get_user_meta($user->ID, '_google_sub', true);
        if ($persisted_sub === '' || !hash_equals($persisted_sub, $google_sub)) {
            mumbai_log("SSO failed to verify persisted _google_sub for user {$user->ID}");
            $rolled_back = false;
            if ($is_new_user) {
                if (!function_exists('wp_delete_user') && defined('ABSPATH') && file_exists(ABSPATH . 'wp-admin/includes/user.php')) {
                    require_once ABSPATH . 'wp-admin/includes/user.php';
                }
                if (function_exists('wp_delete_user')) {
                    $rolled_back = (bool) wp_delete_user($user->ID);
                    mumbai_log("Rolled back incomplete SSO user {$user->ID}: " . ($rolled_back ? 'yes' : 'no'));
                }
            }
            return new WP_Error(
                'sso_link_persistence_failed',
                $rolled_back
                    ? 'Unable to finish Google sign-in right now. Please try signing in with Google again.'
                    : 'Unable to finish Google sign-in right now. Please try signing in with Google again or contact support.',
                ['status' => 500]
            );
        }
    } finally {
        if ($has_reg_lock) {
            $wpdb->get_var($wpdb->prepare('SELECT RELEASE_LOCK(%s)', $reg_lock));
        }
    }

    // Clear any lockouts since SSO succeeds without password
    delete_user_meta($user->ID, '_mumbai_failed_logins');
    delete_user_meta($user->ID, '_mumbai_lockout_until');

    wp_set_current_user($user->ID);

    $expiration = time() + (30 * DAY_IN_SECONDS);
    try {
        $session_data = mumbai_with_user_session_lock($user->ID, function () use ($user, $expiration) {
            return mumbai_create_versioned_session_token($user->ID, $expiration, 'customer');
        });
        if (is_wp_error($session_data)) {
            return $session_data;
        }
        $session_token = $session_data['token'];
        $session_version = (int) $session_data['version'];
        $session_panel = $session_data['panel'] ?? 'customer';
    } catch (\Throwable $e) {
        mumbai_log("SSO session token generation failed: " . $e->getMessage());
        return new WP_Error('session_error', 'Unable to establish secure session.', ['status' => 500]);
    }

    wp_set_auth_cookie($user->ID, true, is_ssl(), $session_token);

    $logged_in_cookie = wp_generate_auth_cookie($user->ID, $expiration, 'logged_in', $session_token);
    $_COOKIE[LOGGED_IN_COOKIE] = $logged_in_cookie;
    $rest_nonce = wp_create_nonce('wp_rest');

    mumbai_log("User {$user->ID} logged in via SSO with session version {$session_version}.");

    $is_phone_verified = function_exists('mumbai_is_user_phone_verified')
        ? (bool) mumbai_is_user_phone_verified($user->ID)
        : false;

    return [
        'success'     => true,
        'message'     => 'SSO successful.',
        'is_new_user' => $is_new_user,
        'user'        => [
            'id'                => $user->ID,
            'name'              => $user->display_name,
            'first_name'        => (string) get_user_meta($user->ID, 'first_name', true),
            'last_name'         => (string) get_user_meta($user->ID, 'last_name', true),
            'email'             => $user->user_email,
            'phone'             => function_exists('mumbai_get_user_contact_phone') ? (string) mumbai_get_user_contact_phone($user->ID) : '',
            'username'          => $user->user_login,
            'roles'             => array_values((array) $user->roles),
            'is_phone_verified' => $is_phone_verified,
            'is_google_user' => true,
            'has_usable_password' => (bool) get_user_meta($user->ID, '_mumbai_has_custom_password', true),
            'is_suspended' => function_exists('mumbai_is_customer_suspended') && mumbai_is_customer_suspended($user->ID),
        ],
        'session'     => $logged_in_cookie,
        'cookie_name' => LOGGED_IN_COOKIE,
        'rest_nonce'  => $rest_nonce,
        'expires_at'      => $expiration,
        'server_now'      => time(),
        'session_version' => $session_version,
        'session_panel'   => $session_panel,
    ];
}

/*
 * ─────────────────────────────────────────────
 * REGISTER
 * ─────────────────────────────────────────────
 */
function mumbai_register(WP_REST_Request $request)
{
    global $wpdb;
    $lock = 'mumbai_reg_' . md5(strtolower(trim((string) $request->get_param('email'))));
    if (!(int) $wpdb->get_var($wpdb->prepare('SELECT GET_LOCK(%s, 5)', $lock))) {
        return new WP_Error('registration_busy', 'Registration is in progress. Please retry.', ['status' => 429]);
    }
    try {
        return mumbai_register_locked($request);
    } finally {
        $wpdb->get_var($wpdb->prepare('SELECT RELEASE_LOCK(%s)', $lock));
    }
}

function mumbai_register_locked(WP_REST_Request $request)
{
    $terms = mumbai_require_signup_terms($request);
    if (is_wp_error($terms)) return $terms;

    $first_name = sanitize_text_field($request->get_param('first_name'));
    $last_name  = sanitize_text_field($request->get_param('last_name'));
    $name       = sanitize_text_field($request->get_param('name'));
    $email      = sanitize_email($request->get_param('email'));
    $password   = $request->get_param('password');

    if (empty($first_name) || empty($last_name)) {
        if (!empty($name)) {
            $parts = preg_split('/\s+/', trim($name));
            if (empty($first_name) && !empty($parts[0])) {
                $first_name = $parts[0];
            }
            if (empty($last_name) && count($parts) > 1) {
                $last_name = implode(' ', array_slice($parts, 1));
            }
        }
    }

    $first_name = mumbai_normalize_name($first_name);
    $last_name  = mumbai_normalize_name($last_name);

    if (empty($first_name)) {
        return new WP_Error(
            'missing_first_name',
            'First name is required.',
            ['status' => 400]
        );
    }
    if (!mumbai_is_valid_person_name($first_name)) {
        return new WP_Error(
            'invalid_first_name',
            'First name can only contain letters, spaces, hyphens, apostrophes, and periods.',
            ['status' => 400]
        );
    }

    if (empty($last_name)) {
        return new WP_Error(
            'missing_last_name',
            'Last name is required.',
            ['status' => 400]
        );
    }
    if (!mumbai_is_valid_person_name($last_name)) {
        return new WP_Error(
            'invalid_last_name',
            'Last name can only contain letters, spaces, hyphens, apostrophes, and periods.',
            ['status' => 400]
        );
    }

    $full_name = trim("{$first_name} {$last_name}");

    if (!$email || !$password) {
        return new WP_Error(
            'missing_fields',
            'Name, email and password are required.',
            ['status' => 400]
        );
    }
    if (!is_email($email)) {
        return new WP_Error(
            'invalid_email',
            'Please enter a valid email address.',
            ['status' => 400]
        );
    }
    $pw_check = mumbai_validate_password($password);
    if ($pw_check !== true) {
        return new WP_Error(
            'weak_password',
            $pw_check,
            ['status' => 400]
        );
    }
    if (email_exists($email)) {
        return new WP_Error(
            'email_exists',
            'An account with this email already exists.',
            ['status' => 409]
        );
    }
    $norm_email = strtolower(trim($email));
    $otp_hash = sanitize_text_field($request->get_param('otp_hash'));
    $transient_key = '_mumbai_reg_otp_' . md5($norm_email);
    $registration_token = (string) $request->get_param('registration_token');
    $grant_key = '_mumbai_reg_grant_' . md5($norm_email);
    if ($registration_token !== '') {
        $grant = get_transient($grant_key);
        if (!is_string($grant) || !hash_equals($grant, hash('sha256', $registration_token))) {
            return new WP_Error('expired_registration', 'Email verification has expired. Please request a new code.', ['status' => 400]);
        }
    } elseif (!empty($otp_hash)) {
        $stored = get_transient($transient_key);
        if (!$stored || !is_array($stored) || empty($stored['hash'])) {
            return new WP_Error('expired_otp', 'Verification code has expired or was not requested.', ['status' => 400]);
        }
        if (!empty($stored['expires']) && time() > (int) $stored['expires']) {
            delete_transient($transient_key);
            return new WP_Error('expired_otp', 'Verification code has expired. Please request a new code.', ['status' => 400]);
        }
        if (($stored['attempts'] ?? 0) >= 5) {
            delete_transient($transient_key);
            return new WP_Error('too_many_attempts', 'Too many invalid attempts. Please request a new code.', ['status' => 429]);
        }
        if (!hash_equals((string) $stored['hash'], (string) $otp_hash)) {
            $stored['attempts'] = ($stored['attempts'] ?? 0) + 1;
            $remaining_ttl = !empty($stored['expires']) ? max(1, (int) $stored['expires'] - time()) : 300;
            set_transient($transient_key, $stored, $remaining_ttl);
            return new WP_Error('invalid_otp', 'Invalid verification code.', ['status' => 400]);
        }
    } else {
        return new WP_Error('verification_required', 'Email verification is required.', ['status' => 400]);
    }
    $phone = sanitize_text_field($request->get_param('phone'));
    if (!empty($phone)) {
        $existing_by_phone = mumbai_get_user_by_phone($phone);
        if ($existing_by_phone) {
            return new WP_Error(
                'phone_exists',
                'An account with this phone number already exists.',
                ['status' => 409]
            );
        }
    }
    // Create unique username from email with safe fallback (M3 fix)
    $email_prefix = current(explode('@', $email));
    $username = sanitize_user($email_prefix, true);
    if (empty($username)) {
        $username = 'customer_' . wp_generate_password(8, false, false);
    }
    $original_username = $username;
    $counter = 1;
    while (username_exists($username)) {
        $username = $original_username . $counter;
        $counter++;
    }
    $user_id = wp_create_user(
        $username,
        $password,
        $email
    );
    if (is_wp_error($user_id)) {
        return new WP_Error(
            'registration_failed',
            $user_id->get_error_message(),
            ['status' => 500]
        );
    }
    $terms = mumbai_record_signup_terms($user_id);
    if (is_wp_error($terms)) return $terms;
    if (!empty($otp_hash)) {
        delete_transient($transient_key);
    }
    delete_transient($grant_key);
    update_user_meta($user_id, '_mumbai_has_custom_password', true);
    // Assign WooCommerce customer role (M4 fix) and set display name
    $wp_user = new WP_User($user_id);
    $wp_user->set_role('customer');

    wp_update_user([
        'ID'           => $user_id,
        'first_name'   => $first_name,
        'last_name'    => $last_name,
        'display_name' => $full_name,
        'nickname'     => $full_name,
    ]);

    update_user_meta($user_id, 'billing_first_name', $first_name);
    update_user_meta($user_id, 'billing_last_name', $last_name);
    update_user_meta($user_id, 'shipping_first_name', $first_name);
    update_user_meta($user_id, 'shipping_last_name', $last_name);
    if (!empty($phone)) {
        $clean_phone = mumbai_normalize_phone($phone);
        update_user_meta($user_id, 'billing_phone', $clean_phone);
    }
    mumbai_sync_customer_search_index($user_id);

    // Check if email was pre-allowlisted for employee access
    $norm_email = strtolower(trim($email));
    $invitation_result = mumbai_with_employee_allowlist_lock(function () use ($user_id, $norm_email) {
        $allowlist = (array) get_option('_mumbai_employee_allowlist', []);
        if (!isset($allowlist[$norm_email])) return true;
        $entry = $allowlist[$norm_email];
        if (!add_user_meta($user_id, '_mumbai_employee_status', 'pending', true)) return true;
        update_user_meta($user_id, '_mumbai_employee_requested_at', $entry['requested_at'] ?? time());
        update_user_meta($user_id, '_mumbai_employee_notes', $entry['notes'] ?? '');
        if (!empty($entry['requested_role'])) {
            update_user_meta($user_id, '_mumbai_employee_requested_role', $entry['requested_role']);
        }
        if (!empty($entry['added_by'])) {
            update_user_meta($user_id, '_mumbai_employee_added_by', $entry['added_by']);
        }
        unset($allowlist[$norm_email]);
        update_option('_mumbai_employee_allowlist', $allowlist);
        mumbai_log("Allowlisted employee registered as customer pending admin approval: {$user_id} ({$norm_email})");
        return true;
    });
    if (is_wp_error($invitation_result)) {
        mumbai_log("Staff invitation could not be processed during registration for user {$user_id}.");
    }

    $user = get_user_by('id', $user_id);
    mumbai_log("New user registered: {$user_id}");

    $user_payload = [
        'id'                  => $user->ID,
        'name'                => $user->display_name,
        'email'               => $user->user_email,
        'username'            => $user->user_login,
        'roles'               => array_values((array) $user->roles),
        'is_google_user'      => false,
        'has_usable_password' => true,
        'is_suspended'        => function_exists('mumbai_is_customer_suspended') && mumbai_is_customer_suspended($user_id),
    ];

    /*
     * Automatically log in newly registered user and generate session.
     * The account is already created and the OTP/grant consumed, so if session
     * establishment fails here, report a partial success so the client can guide
     * the customer to sign in instead of retrying registration.
     */
    wp_set_current_user($user_id);
    $expiration = time() + (30 * DAY_IN_SECONDS);
    try {
        $session_data = mumbai_with_user_session_lock($user_id, function () use ($user_id, $expiration) {
            return mumbai_create_versioned_session_token($user_id, $expiration, 'customer');
        });
        if (is_wp_error($session_data)) {
            mumbai_log("Registration session token WP_Error for user {$user_id}: " . $session_data->get_error_message());
            return [
                'success'             => true,
                'session_established' => false,
                'message'             => 'Account created successfully. Please sign in to continue.',
                'user'                => $user_payload,
                'server_now'          => time(),
            ];
        }
        $session_token = $session_data['token'];
        $session_version = (int) $session_data['version'];
        $session_panel = $session_data['panel'] ?? 'customer';
    } catch (\Throwable $e) {
        mumbai_log("Registration session token generation failed: " . $e->getMessage());
        return [
            'success'             => true,
            'session_established' => false,
            'message'             => 'Account created successfully. Please sign in to continue.',
            'user'                => $user_payload,
            'server_now'          => time(),
        ];
    }

    wp_set_auth_cookie($user_id, true, is_ssl(), $session_token);
    $logged_in_cookie = wp_generate_auth_cookie($user_id, $expiration, 'logged_in', $session_token);
    $_COOKIE[LOGGED_IN_COOKIE] = $logged_in_cookie;
    $rest_nonce = wp_create_nonce('wp_rest');

    return [
        'success'             => true,
        'session_established' => true,
        'message'             => 'Account created successfully.',
        'user'                => $user_payload,
        'session'             => $logged_in_cookie,
        'cookie_name'         => LOGGED_IN_COOKIE,
        'rest_nonce'          => $rest_nonce,
        'expires_at'          => $expiration,
        'server_now'          => time(),
        'session_version'     => $session_version,
        'session_panel'       => 'customer',
    ];
}
/*
 * ─────────────────────────────────────────────
 * FORGOT PASSWORD
 * ─────────────────────────────────────────────
 * Generates a hashed, single-use, time-limited
 * reset token and emails it to the user.
 */
function mumbai_forgot_password(WP_REST_Request $request)
{
    $email = sanitize_email($request->get_param('email'));
    if (!$email || !is_email($email)) {
        return new WP_Error(
            'invalid_email',
            'Please enter a valid email address.',
            ['status' => 400]
        );
    }
    // Generic response — never reveal if email exists
    $generic_response = [
        'success' => true,
        'message' => 'If an account exists with this email, a password reset link has been sent.',
    ];
    $user = get_user_by('email', $email);
    if (!$user) {
        $user = get_user_by('login', $email);
    }
    if (!$user || mumbai_is_privileged_account($user) || mumbai_is_google_only_account($user)) {
        if ($user) {
            mumbai_log("Blocked storefront forgot-password attempt for user {$user->ID}");
        }
        return $generic_response;
    }
    // Rate limit & store legacy reset token under per-user reset lock, bound to credential version
    global $wpdb;
    $has_db_lock = !empty($wpdb) && method_exists($wpdb, 'get_var');
    $lock_name = 'mumbai_reset_' . (int) $user->ID;
    if ($has_db_lock) {
        $got_lock = (int) $wpdb->get_var($wpdb->prepare("SELECT GET_LOCK(%s, 5)", $lock_name));
        if (!$got_lock) {
            return new WP_Error('lock_timeout', 'Password reset in progress, please retry.', ['status' => 429]);
        }
    }
    try {
        $last_request = (int) get_user_meta($user->ID, '_mumbai_last_reset_request', true);
        if ($last_request && (time() - $last_request) < 60) {
            return $generic_response;
        }
        update_user_meta($user->ID, '_mumbai_last_reset_request', time());

        // Generate secure random token
        $token      = wp_generate_password(64, false, false);
        $token_hash = hash('sha256', $token);
        $expires    = time() + (30 * MINUTE_IN_SECONDS);
        $cred_ver   = mumbai_get_credential_version($user->ID);
        update_user_meta($user->ID, '_mumbai_reset_token', $token_hash);
        update_user_meta($user->ID, '_mumbai_reset_expires', $expires);
        update_user_meta($user->ID, '_mumbai_reset_token_cred_ver', $cred_ver);
    } finally {
        if ($has_db_lock) {
            $wpdb->query($wpdb->prepare("SELECT RELEASE_LOCK(%s)", $lock_name));
        }
    }
    $reset_url = MUMBAI_FRONTEND_URL . '/reset-password?token=' . rawurlencode($token);
    $subject = 'Reset your Mumbai Collection password';
    $message  = "Hello {$user->display_name},\n\n";
    $message .= "We received a request to reset your Mumbai Collection password.\n\n";
    $message .= "Click the link below to create a new password:\n\n";
    $message .= $reset_url . "\n\n";
    $message .= "This link will expire in 30 minutes.\n\n";
    $message .= "If you did not request this, you can safely ignore this email.\n\n";
    $message .= "Mumbai Collection";
    $sent = wp_mail($user->user_email, $subject, $message);
    if (!$sent) {
        mumbai_log("Failed to send password reset email to user {$user->ID}");
        return $generic_response;
    }
    mumbai_log("Password reset email sent to user {$user->ID}");
    return $generic_response;
}
/*
 * ─────────────────────────────────────────────
 * RESET PASSWORD
 * ─────────────────────────────────────────────
 */
function mumbai_reset_password(WP_REST_Request $request)
{
    $token    = sanitize_text_field($request->get_param('token'));
    $password = $request->get_param('password');
    if (!$token || !$password) {
        return new WP_Error(
            'missing_fields',
            'Reset token and password are required.',
            ['status' => 400]
        );
    }
    $pw_check = mumbai_validate_password($password);
    if ($pw_check !== true) {
        return new WP_Error(
            'weak_password',
            $pw_check,
            ['status' => 400]
        );
    }
    $token_hash = hash('sha256', $token);
    $users = get_users([
        'meta_key'   => '_mumbai_reset_token',
        'meta_value' => $token_hash,
        'number'     => 1,
        'fields'     => 'all',
    ]);
    if (empty($users)) {
        return new WP_Error(
            'invalid_token',
            'This password reset link is invalid or has expired.',
            ['status' => 400]
        );
    }
    $user = $users[0];
    if (mumbai_is_privileged_account($user) || mumbai_is_google_only_account($user)) {
        mumbai_clear_all_password_recovery_credentials($user->ID, false);
        mumbai_log("Blocked storefront reset-password attempt for user {$user->ID}");
        return new WP_Error(
            'invalid_token',
            'This password reset link is invalid or has expired.',
            ['status' => 400]
        );
    }

    global $wpdb;
    $has_db_lock = !empty($wpdb) && method_exists($wpdb, 'get_var');
    $lock_name = 'mumbai_reset_' . (int) $user->ID;
    if ($has_db_lock) {
        $got_lock = (int) $wpdb->get_var($wpdb->prepare("SELECT GET_LOCK(%s, 5)", $lock_name));
        if (!$got_lock) {
            return new WP_Error('lock_timeout', 'Password reset in progress, please retry.', ['status' => 429]);
        }
    }

    try {
        if (function_exists('clean_user_cache')) {
            clean_user_cache($user->ID);
        }
        $current_cred_ver = mumbai_get_credential_version($user->ID);

        $stored_token_hash = get_user_meta($user->ID, '_mumbai_reset_token', true);
        $token_cred_ver = (int) get_user_meta($user->ID, '_mumbai_reset_token_cred_ver', true);
        if (!$stored_token_hash || !hash_equals((string) $stored_token_hash, (string) $token_hash) || $token_cred_ver !== $current_cred_ver) {
            return new WP_Error(
                'invalid_token',
                'This password reset link is invalid or has already been used.',
                ['status' => 400]
            );
        }

        $expires = get_user_meta($user->ID, '_mumbai_reset_expires', true);
        if (!$expires || time() > (int) $expires) {
            // Clean up expired token
            delete_user_meta($user->ID, '_mumbai_reset_token');
            delete_user_meta($user->ID, '_mumbai_reset_expires');
            delete_user_meta($user->ID, '_mumbai_reset_token_cred_ver');
            return new WP_Error(
                'expired_token',
                'This password reset link has expired.',
                ['status' => 400]
            );
        }
        // Atomically save the new password, clear all recovery proofs + bump credential
        // version, and revoke all active sessions under the shared per-user session lock
        // so an in-flight login cannot straddle the reset.
        try {
            $session_version = mumbai_with_user_session_lock($user->ID, function () use ($user, $password) {
                reset_password($user, $password);
                update_user_meta($user->ID, '_mumbai_has_custom_password', true);
                mumbai_clear_all_password_recovery_credentials($user->ID);
                return mumbai_revoke_all_user_sessions_locked($user->ID);
            });
        } catch (\Throwable $e) {
            mumbai_log("Password reset session revocation failed for user {$user->ID}: " . $e->getMessage());
            return new WP_Error('session_revocation_failed', 'Password was updated, but active sessions could not be revoked. Please sign in again.', ['status' => 500]);
        }
        if (is_wp_error($session_version)) {
            return $session_version;
        }

        // Also clear any login lockout so user can log in immediately
        delete_user_meta($user->ID, '_mumbai_failed_logins');
        delete_user_meta($user->ID, '_mumbai_lockout_until');
        mumbai_log("Password reset completed for user {$user->ID}. All sessions revoked with version {$session_version}.");
        return [
            'success'         => true,
            'message'         => 'Password reset successfully. You can now login.',
            'user_id'         => (int) $user->ID,
            'session_version' => $session_version,
        ];
    } finally {
        if ($has_db_lock) {
            $wpdb->query($wpdb->prepare("SELECT RELEASE_LOCK(%s)", $lock_name));
        }
    }
}
/*
 * ─────────────────────────────────────────────
 * LOGOUT
 * ─────────────────────────────────────────────
 * Destroys the WordPress session server-side
 * so the cookie becomes immediately invalid.
 */
function mumbai_logout(WP_REST_Request $request)
{
    $cookie_value = $_COOKIE[LOGGED_IN_COOKIE] ?? '';
    $raw_cookie = $request->get_header('cookie') ?? ($_SERVER['HTTP_COOKIE'] ?? '');
    if ($raw_cookie && defined('LOGGED_IN_COOKIE')) {
        $pattern = '/' . preg_quote(LOGGED_IN_COOKIE, '/') . '=([^;]+)/';
        if (preg_match_all($pattern, $raw_cookie, $all_matches)) {
            if (count($all_matches[0]) > 1) {
                // Reject ambiguous / multiple session credentials
                return [
                    'success' => false,
                    'message' => 'Ambiguous session credentials provided.',
                ];
            }
            if (!$cookie_value && !empty($all_matches[1][0])) {
                $cookie_value = urldecode($all_matches[1][0]);
            }
        }
    }
    if (!$cookie_value) {
        return [
            'success' => true,
            'message' => 'Already logged out.',
        ];
    }
    try {
        $user_id = wp_validate_auth_cookie($cookie_value, 'logged_in');
        if ($user_id) {
            /*
             * Extract the session token from the cookie and
             * destroy only THIS session (not all devices).
             */
            $parsed = wp_parse_auth_cookie($cookie_value, 'logged_in');
            $token = $parsed ? ($parsed['token'] ?? '') : wp_get_session_token();
            if ($token) {
                $destroy_result = mumbai_with_user_session_lock($user_id, function () use ($user_id, $token) {
                    if (function_exists('wp_cache_delete')) {
                        wp_cache_delete($user_id, 'user_meta');
                    }
                    $session_manager = WP_Session_Tokens::get_instance($user_id);
                    $session_manager->destroy($token);
                    if (function_exists('wp_cache_delete')) {
                        wp_cache_delete($user_id, 'user_meta');
                    }
                    $remaining = $session_manager->get($token);
                    if (!empty($remaining)) {
                        return [
                            'success' => false,
                            'message' => 'Could not destroy session token in WordPress database.',
                        ];
                    }
                    return ['success' => true];
                });
                if (is_wp_error($destroy_result)) {
                    return [
                        'success' => false,
                        'message' => $destroy_result->get_error_message(),
                    ];
                }
                if (empty($destroy_result['success'])) {
                    return $destroy_result;
                }
            } else {
                // A valid cookie normally has an extractable token. Failure to extract it
                // must never turn a single-device logout into an unexpected all-device logout.
                mumbai_log("Warning: Could not parse session token for user {$user_id} on single logout; skipping token destruction.");
                return [
                    'success' => false,
                    'message' => 'Could not parse session token to destroy.',
                ];
            }
            mumbai_log("User {$user_id} logged out.");
        }
        return [
            'success' => true,
            'message' => 'Logged out successfully.',
        ];
    } catch (\Throwable $e) {
        mumbai_log("Logout error: " . $e->getMessage());
        return [
            'success' => false,
            'message' => 'Logout error: ' . $e->getMessage(),
        ];
    }
}
/*
 * ─────────────────────────────────────────────
 * ME (Session Validation)
 * ─────────────────────────────────────────────
 * Returns ONLY what the Node backend needs.
 * No cookie names, no debug data.
 */
/**
 * Normalize extra whitespace in a person's name (collapse multiple whitespace characters to a single space).
 */
function mumbai_normalize_name($name) {
    if (!is_string($name)) return '';
    return trim(preg_replace('/\s+/u', ' ', $name));
}

/**
 * Validates that a person's name:
 * 1. Has non-empty content (1 to 100 characters).
 * 2. Starts with a Unicode letter or mark.
 * 3. Contains only Unicode letters, marks (supporting Indian scripts like Devanagari, Gujarati, etc.),
 *    spaces, hyphens, apostrophes, and periods for initials.
 * 4. Rejects punctuation/symbols such as semicolons (;), colons, brackets, @, $, digits, etc.
 * 5. Contains at least one letter.
 */
function mumbai_is_valid_person_name($name) {
    $normalized = mumbai_normalize_name($name);
    if ($normalized === '' || strlen($normalized) < 1 || strlen($normalized) > 200) {
        return false;
    }
    // Must start with a Unicode letter or mark, allow letters, marks, spaces, hyphens, apostrophes, and periods
    if (!preg_match('/^[\p{L}\p{M}][\p{L}\p{M}\s.\'’\-]*$/u', $normalized)) {
        return false;
    }
    // Must contain at least one Unicode letter or mark
    return (bool) preg_match('/[\p{L}\p{M}]/u', $normalized);
}

/**
 * Validates password complexity:
 * 1. At least 8 characters long (and max 256).
 * 2. At least one uppercase letter (A-Z).
 * 3. At least one lowercase letter (a-z).
 * 4. At least one number (0-9).
 * 5. At least one special character (e.g. !@#$%^&*).
 *
 * Returns true if valid, or an error message string if invalid.
 */
function mumbai_validate_password($password) {
    if (!is_string($password) || empty($password)) {
        return 'Password is required.';
    }
    if (strlen($password) < 8) {
        return 'Password must be at least 8 characters long.';
    }
    if (strlen($password) > 256) {
        return 'Password is too long (maximum 256 characters).';
    }
    if (!preg_match('/[A-Z]/', $password)) {
        return 'Password must contain at least one uppercase letter (A-Z).';
    }
    if (!preg_match('/[a-z]/', $password)) {
        return 'Password must contain at least one lowercase letter (a-z).';
    }
    if (!preg_match('/[0-9]/', $password)) {
        return 'Password must contain at least one number (0-9).';
    }
    if (!preg_match('/[^A-Za-z0-9]/', $password)) {
        return 'Password must contain at least one special character (e.g. !@#$%^&*).';
    }
    return true;
}

function mumbai_is_valid_password($password) {
    return mumbai_validate_password($password) === true;
}

/**
 * Normalize phone number to 10-digit Indian local format
 */
function mumbai_normalize_phone($phone) {
    if (empty($phone)) return '';
    $clean = preg_replace('/\D/', '', (string) $phone);
    if (strlen($clean) === 12 && str_starts_with($clean, '91')) {
        $clean = substr($clean, 2);
    }
    if (strlen($clean) === 11 && str_starts_with($clean, '0')) {
        $clean = substr($clean, 1);
    }
    return $clean;
}

/**
 * Return the customer's valid 10-digit Indian contact number, if present.
 * Phone numbers are billing/shipping contact data and are not OTP-verified.
 */
function mumbai_get_user_contact_phone($user_id) {
    $phones = mumbai_get_user_all_contact_phones($user_id);
    return !empty($phones) ? $phones[0] : '';
}

/**
 * Extract all distinct, normalized 10-digit Indian contact phone numbers for a user
 * from authoritative contact sources: billing_phone, _mumbai_user_profile, and _mumbai_saved_addresses.
 *
 * @param int $user_id
 * @return array List of unique normalized 10-digit phone strings
 */
function mumbai_get_user_all_contact_phones($user_id) {
    if (!$user_id) {
        return [];
    }

    $candidates = [(string) get_user_meta($user_id, 'billing_phone', true)];
    $profile = get_user_meta($user_id, '_mumbai_user_profile', true);
    if (is_array($profile) && !empty($profile['phone'])) {
        $candidates[] = (string) $profile['phone'];
    }

    $addresses = get_user_meta($user_id, '_mumbai_saved_addresses', true);
    if (is_array($addresses)) {
        foreach ($addresses as $addr) {
            if (is_array($addr) && !empty($addr['phone'])) {
                $candidates[] = (string) $addr['phone'];
            }
        }
    }

    $unique_phones = [];
    foreach ($candidates as $candidate) {
        $clean_phone = mumbai_normalize_phone($candidate);
        if (preg_match('/^[6-9][0-9]{9}$/', $clean_phone)) {
            $unique_phones[$clean_phone] = $clean_phone;
        }
    }

    return array_values($unique_phones);
}

function mumbai_is_user_phone_verified($user_id) {
    return mumbai_get_user_contact_phone($user_id) !== '';
}

function mumbai_me()
{
    if (!defined('LOGGED_IN_COOKIE')) {
        return [
            'logged_in'       => false,
            'current_user_id' => 0,
            'roles'           => [],
        ];
    }

    $cookie_value = $_COOKIE[LOGGED_IN_COOKIE] ?? '';
    if (!empty($_SERVER['HTTP_COOKIE']) && defined('LOGGED_IN_COOKIE')) {
        $raw_cookie = (string) $_SERVER['HTTP_COOKIE'];
        $pattern = '/' . preg_quote(LOGGED_IN_COOKIE, '/') . '=([^;]+)/';
        if (preg_match_all($pattern, $raw_cookie, $all_matches)) {
            if (count($all_matches[0]) > 1) {
                // Ambiguous credentials: fail closed strictly
                return [
                    'logged_in'       => false,
                    'current_user_id' => 0,
                    'roles'           => [],
                ];
            }
            if (!$cookie_value && !empty($all_matches[1][0])) {
                $cookie_value = urldecode($all_matches[1][0]);
            }
        }
    }
    $validated_user_id = 0;

    if ($cookie_value) {
        $validated_user_id = wp_validate_auth_cookie(
            $cookie_value,
            'logged_in'
        );

        // wp_validate_auth_cookie returns false on failure
        if ($validated_user_id === false) {
            $validated_user_id = 0;
        }
    }

    $user = $validated_user_id
        ? get_user_by('id', $validated_user_id)
        : null;

    // Enforce 12-hour session lifetime on existing/active staff sessions in WordPress
    if ($user && $cookie_value && class_exists('WP_Session_Tokens')) {
        $user_roles = (array) $user->roles;
        $is_staff = !empty(array_intersect(['administrator', 'employee', 'shop_manager'], $user_roles));
        if ($is_staff) {
            $cookie_elements = wp_parse_auth_cookie($cookie_value, 'logged_in');
            if ($cookie_elements && !empty($cookie_elements['token'])) {
                $token = $cookie_elements['token'];
                $manager = WP_Session_Tokens::get_instance($user->ID);
                $session = $manager->get($token);
                if (is_array($session)) {
                    $login_time = !empty($session['login']) ? (int) $session['login'] : 0;
                    $max_allowed_expiration = $login_time > 0
                        ? $login_time + (12 * HOUR_IN_SECONDS)
                        : time() + (12 * HOUR_IN_SECONDS);

                    // If the session was created more than 12 hours ago, revoke it immediately
                    if ($login_time > 0 && time() > $max_allowed_expiration) {
                        $manager->destroy($token);
                        return [
                            'logged_in'       => false,
                            'current_user_id' => 0,
                            'roles'           => [],
                        ];
                    }

                    // If expiration exceeds 12 hours from session creation, clamp it
                    if (isset($session['expiration']) && (int) $session['expiration'] > $max_allowed_expiration) {
                        $session['expiration'] = $max_allowed_expiration;
                        $manager->update($token, $session);
                    }
                }
            }
        }
    }

    $is_phone_verified = false;
    $is_suspended = false;
    $phone = '';
    $verified_phone = '';
    $display_name = '';
    $first_name = '';
    $last_name = '';
    $has_usable_password = false;
    if ($user) {
        // Treat unmarked legacy credentials as established without mutating
        // user metadata during a read-only session validation request.
        $has_usable_password = metadata_exists('user', $user->ID, '_mumbai_has_custom_password')
            ? (bool) get_user_meta($user->ID, '_mumbai_has_custom_password', true)
            : true;
        $is_phone_verified = mumbai_is_user_phone_verified($user->ID);
        $is_suspended = function_exists('mumbai_is_customer_suspended') ? mumbai_is_customer_suspended($user->ID) : false;
        $phone = (string) get_user_meta($user->ID, 'billing_phone', true);
        $prof = get_user_meta($user->ID, '_mumbai_user_profile', true);
        if (empty($phone) && is_array($prof) && !empty($prof['phone'])) {
            $phone = (string) $prof['phone'];
        }
        $verified_phone = mumbai_get_user_contact_phone($user->ID);
        if (is_array($prof) && !empty($prof['full_name'])) {
            $display_name = trim((string) $prof['full_name']);
        }
        $first_name = (string) get_user_meta($user->ID, 'first_name', true);
        $last_name = (string) get_user_meta($user->ID, 'last_name', true);
        if (empty($first_name)) {
            $first_name = (string) get_user_meta($user->ID, 'billing_first_name', true);
        }
        if (empty($last_name)) {
            $last_name = (string) get_user_meta($user->ID, 'billing_last_name', true);
        }
        if (empty($display_name)) {
            $billing_first = (string) get_user_meta($user->ID, 'billing_first_name', true);
            $billing_last = (string) get_user_meta($user->ID, 'billing_last_name', true);
            $full = trim("{$first_name} {$last_name}");
            $billing_full = trim("{$billing_first} {$billing_last}");
            $display_name = $full ?: ($billing_full ?: trim((string) $user->display_name));
        }
    }

    $session_expiration = 0;
    $token_version = 0;
    $token_panel = null;
    if ($user && $cookie_value && class_exists('WP_Session_Tokens')) {
        $cookie_elements = wp_parse_auth_cookie($cookie_value, 'logged_in');
        if ($cookie_elements && !empty($cookie_elements['token'])) {
            $parsed_token = $cookie_elements['token'];
            $tok_manager = WP_Session_Tokens::get_instance($user->ID);
            $user_sess = $tok_manager->get($parsed_token);
            if (is_array($user_sess) && !empty($user_sess['expiration'])) {
                $session_expiration = (int) $user_sess['expiration'];
                // Get the token's own bound issuance version (0 for legacy unversioned tokens)
                $token_version = isset($user_sess['version']) ? (int) $user_sess['version'] : 0;
                $token_panel = isset($user_sess['panel']) ? mumbai_normalize_session_panel($user_sess['panel']) : null;
            } else {
                // Session token is missing or destroyed in WP_Session_Tokens.
                // Strictly fail closed: do NOT invent an artificial deadline.
                return [
                    'logged_in'       => false,
                    'current_user_id' => 0,
                    'roles'           => [],
                ];
            }
        } else {
            // Unparseable token in cookie
            return [
                'logged_in'       => false,
                'current_user_id' => 0,
                'roles'           => [],
            ];
        }
    }

    // Fail closed if session has expired or expiration timestamp is non-positive
    if ($session_expiration <= 0 || time() >= $session_expiration) {
        return [
            'logged_in'       => false,
            'current_user_id' => 0,
            'roles'           => [],
        ];
    }

    // Check if token has been superseded by the account's authoritative revocation version
    $raw_ver = $user ? get_user_meta($user->ID, '_mumbai_session_version', true) : '';
    $account_version = ($raw_ver !== '' && $raw_ver !== false && $raw_ver !== null) ? (int) $raw_ver : 0;

    if ($user && $account_version > 0 && $token_version < $account_version) {
        // Destroy superseded token in WordPress database
        if (isset($tok_manager) && !empty($parsed_token)) {
            $tok_manager->destroy($parsed_token);
        }
        mumbai_log("Token version {$token_version} superseded by account revocation version {$account_version} for user {$user->ID}; rejected.");
        return [
            'logged_in'       => false,
            'current_user_id' => 0,
            'roles'           => [],
        ];
    }

    return [
        'logged_in'          => $validated_user_id > 0,
        'current_user_id'    => $validated_user_id,
        'email'              => $user ? (string) $user->user_email : '',
        'username'           => $user ? (string) $user->user_login : '',
        'first_name'         => $first_name,
        'last_name'          => $last_name,
        'roles'              => $user ? array_values($user->roles) : [],
        'name'               => $display_name,
        'display_name'       => $display_name,
        'is_phone_verified'  => $is_phone_verified,
        'is_suspended'       => $is_suspended,
        'phone'              => $phone,
        'verified_phone'     => $verified_phone,
        'is_google_user'     => $user ? (bool) get_user_meta($user->ID, '_google_sub', true) : false,
        'has_usable_password' => $has_usable_password,
        'expires_at'          => $session_expiration,
        'server_now'          => time(),
        'session_version'     => $token_version,
        'session_panel'       => $token_panel,
    ];
}
/*
 * ─────────────────────────────────────────────
 * INTERNAL PERMISSION CHECK
 * ─────────────────────────────────────────────
 * Validates X-Mumbai-Internal-Key header and
 * X-Mumbai-User-ID header for Node.js calls.
 */
function mumbai_internal_server_permission(WP_REST_Request $request)
{
    if (!mumbai_has_internal_key_configured()) {
        return new WP_Error(
            'plugin_misconfigured',
            'Server configuration error.',
            ['status' => 500]
        );
    }
    $api_key = $request->get_header('X-Mumbai-Internal-Key');
    if (!$api_key) {
        return new WP_Error(
            'missing_internal_key',
            'Authentication required.',
            ['status' => 401]
        );
    }
    if (!mumbai_is_valid_internal_key($api_key)) {
        mumbai_log('Invalid internal API key attempt.');
        return new WP_Error(
            'invalid_internal_key',
            'Authentication failed.',
            ['status' => 401]
        );
    }
    return true;
}

function mumbai_internal_permission(WP_REST_Request $request)
{
    $server_check = mumbai_internal_server_permission($request);
    if (is_wp_error($server_check)) {
        return $server_check;
    }
    $user_id = absint(
        $request->get_header('X-Mumbai-User-ID')
    );
    if (!$user_id) {
        return new WP_Error(
            'missing_user_id',
            'User authentication required.',
            ['status' => 401]
        );
    }
    $user = get_user_by('id', $user_id);
    if (!$user) {
        return new WP_Error(
            'invalid_user_id',
            'Invalid user.',
            ['status' => 401]
        );
    }
    return true;
}
/*
 * ─────────────────────────────────────────────
 * ADDRESSES: GET
 * ─────────────────────────────────────────────
 */
function mumbai_get_addresses(WP_REST_Request $request)
{
    $user_id = absint(
        $request->get_header('X-Mumbai-User-ID')
    );
    if (!$user_id) {
        return new WP_Error(
            'missing_user_id',
            'User ID is required.',
            ['status' => 401]
        );
    }
    $addresses = get_user_meta(
        $user_id,
        '_mumbai_saved_addresses',
        true
    );
    if (!is_array($addresses)) {
        $addresses = [];
    }
    return [
        'success'   => true,
        'addresses' => $addresses,
    ];
}
/*
 * ─────────────────────────────────────────────
 * ADDRESSES: SAVE (POST)
 * ─────────────────────────────────────────────
 */
/**
 * Sanitizes and validates address input from REST request.
 *
 * @param WP_REST_Request $request
 * @return array|WP_Error Cleaned fields on success, WP_Error on validation failure.
 */
function mumbai_validate_address_input(WP_REST_Request $request)
{
    $type          = sanitize_key($request->get_param('type'));
    $first_name    = sanitize_text_field($request->get_param('first_name'));
    $last_name     = sanitize_text_field($request->get_param('last_name'));
    $full_name     = sanitize_text_field($request->get_param('full_name'));
    $phone         = sanitize_text_field($request->get_param('phone'));
    $address_line1 = sanitize_text_field($request->get_param('address_line1'));
    $address_line2 = sanitize_text_field($request->get_param('address_line2'));
    $city          = sanitize_text_field($request->get_param('city'));
    $state         = sanitize_text_field($request->get_param('state'));
    $pincode       = sanitize_text_field($request->get_param('pincode'));

    if (empty($first_name) || empty($last_name)) {
        if (!empty($full_name)) {
            $parts = preg_split('/\s+/', trim($full_name));
            if (empty($first_name) && !empty($parts[0])) {
                $first_name = $parts[0];
            }
            if (empty($last_name) && count($parts) > 1) {
                $last_name = implode(' ', array_slice($parts, 1));
            }
        }
    }

    $first_name = mumbai_normalize_name($first_name);
    $last_name  = mumbai_normalize_name($last_name);

    if (empty($first_name)) {
        return new WP_Error(
            'missing_first_name',
            'First name is required.',
            ['status' => 400]
        );
    }
    if (!mumbai_is_valid_person_name($first_name)) {
        return new WP_Error(
            'invalid_first_name',
            'First name can only contain letters, spaces, hyphens, apostrophes, and periods.',
            ['status' => 400]
        );
    }

    if (empty($last_name)) {
        return new WP_Error(
            'missing_last_name',
            'Last name is required.',
            ['status' => 400]
        );
    }
    if (!mumbai_is_valid_person_name($last_name)) {
        return new WP_Error(
            'invalid_last_name',
            'Last name can only contain letters, spaces, hyphens, apostrophes, and periods.',
            ['status' => 400]
        );
    }

    $clean_full_name = trim("{$first_name} {$last_name}");

    if (!in_array($type, ['home', 'office'], true)) {
        return new WP_Error(
            'invalid_address_type',
            'Address type must be home or office.',
            ['status' => 400]
        );
    }
    if (!$phone || !$address_line1 || !$city || !$state) {
        return new WP_Error(
            'missing_address_fields',
            'Please provide all required address fields.',
            ['status' => 400]
        );
    }

    return [
        'type'          => $type,
        'first_name'    => $first_name,
        'last_name'     => $last_name,
        'full_name'     => $clean_full_name,
        'phone'         => $phone,
        'address_line1' => $address_line1,
        'address_line2' => $address_line2,
        'city'          => $city,
        'state'         => $state,
        'pincode'       => $pincode,
    ];
}

function mumbai_save_address(WP_REST_Request $request)
{
    global $wpdb;
    $user_id = absint(
        $request->get_header('X-Mumbai-User-ID')
    );
    if (!$user_id) {
        return new WP_Error(
            'missing_user_id',
            'User ID is required.',
            ['status' => 401]
        );
    }

    if (!isset($wpdb) || !method_exists($wpdb, 'get_var')) {
        return new WP_Error(
            'database_unavailable',
            'Database service is currently unavailable.',
            ['status' => 503]
        );
    }

    $lock = 'mumbai_addr_' . $user_id;
    $lock_res = $wpdb->get_var($wpdb->prepare('SELECT GET_LOCK(%s, 5)', $lock));
    if ($lock_res === '0' || $lock_res === 0) {
        return new WP_Error(
            'address_busy',
            'Address operation is in progress. Please retry.',
            ['status' => 429]
        );
    }
    if ($lock_res !== '1' && $lock_res !== 1) {
        return new WP_Error(
            'database_lock_failed',
            'Failed to acquire database lock.',
            ['status' => 500]
        );
    }

    try {
        $validated = mumbai_validate_address_input($request);
        if (is_wp_error($validated)) {
            return $validated;
        }

        // Flush WordPress user metadata cache inside lock to eliminate stale reads
        clean_user_cache($user_id);
        if (function_exists('wp_cache_delete')) {
            wp_cache_delete($user_id, 'user_meta');
        }

        $addresses = get_user_meta($user_id, '_mumbai_saved_addresses', true);
        if (!is_array($addresses)) {
            $addresses = [];
        }

        // Strict 1 Home / 1 Office address limit: reject if type is already saved
        foreach ($addresses as $address) {
            if (isset($address['type']) && strtolower((string)$address['type']) === strtolower((string)$validated['type'])) {
                return new WP_Error(
                    'address_type_exists',
                    sprintf(
                        'You already have a saved %s address. Each customer can have at most one Home and one Office address.',
                        ucfirst($validated['type'])
                    ),
                    ['status' => 400]
                );
            }
        }

        $new_address = [
            'id'            => wp_generate_uuid4(),
            'type'          => $validated['type'],
            'first_name'    => $validated['first_name'],
            'last_name'     => $validated['last_name'],
            'full_name'     => $validated['full_name'],
            'phone'         => $validated['phone'],
            'address_line1' => $validated['address_line1'],
            'address_line2' => $validated['address_line2'],
            'city'          => $validated['city'],
            'state'         => $validated['state'],
            'pincode'       => $validated['pincode'] ? $validated['pincode'] : '',
        ];

        $addresses[] = $new_address;
        $saved = update_user_meta($user_id, '_mumbai_saved_addresses', $addresses);
        if ($saved === false) {
            clean_user_cache($user_id);
            if (function_exists('wp_cache_delete')) {
                wp_cache_delete($user_id, 'user_meta');
            }
            $current = get_user_meta($user_id, '_mumbai_saved_addresses', true);
            if ($current !== $addresses) {
                return new WP_Error(
                    'address_save_failed',
                    'Failed to save address to database.',
                    ['status' => 500]
                );
            }
        }

        if (!empty($validated['phone'])) {
            update_user_meta($user_id, 'billing_phone', $validated['phone']);
        }
        return [
            'success'   => true,
            'message'   => ucfirst($validated['type']) . ' address saved successfully.',
            'address'   => $new_address,
            'addresses' => $addresses,
        ];
    } finally {
        $wpdb->get_var($wpdb->prepare('SELECT RELEASE_LOCK(%s)', $lock));
    }
}
/*
 * ─────────────────────────────────────────────
 * ADDRESSES: UPDATE (PUT)
 * ─────────────────────────────────────────────
 */
function mumbai_update_address(WP_REST_Request $request)
{
    global $wpdb;
    $user_id    = absint($request->get_header('X-Mumbai-User-ID'));
    $address_id = sanitize_text_field($request->get_param('id'));
    if (!$user_id) {
        return new WP_Error(
            'missing_user_id',
            'User ID is required.',
            ['status' => 401]
        );
    }
    if (!$address_id) {
        return new WP_Error(
            'missing_address_id',
            'Address ID is required.',
            ['status' => 400]
        );
    }

    if (!isset($wpdb) || !method_exists($wpdb, 'get_var')) {
        return new WP_Error(
            'database_unavailable',
            'Database service is currently unavailable.',
            ['status' => 503]
        );
    }

    $lock = 'mumbai_addr_' . $user_id;
    $lock_res = $wpdb->get_var($wpdb->prepare('SELECT GET_LOCK(%s, 5)', $lock));
    if ($lock_res === '0' || $lock_res === 0) {
        return new WP_Error(
            'address_busy',
            'Address operation is in progress. Please retry.',
            ['status' => 429]
        );
    }
    if ($lock_res !== '1' && $lock_res !== 1) {
        return new WP_Error(
            'database_lock_failed',
            'Failed to acquire database lock.',
            ['status' => 500]
        );
    }

    try {
        $validated = mumbai_validate_address_input($request);
        if (is_wp_error($validated)) {
            return $validated;
        }

        // Flush WordPress user metadata cache inside lock to eliminate stale reads
        clean_user_cache($user_id);
        if (function_exists('wp_cache_delete')) {
            wp_cache_delete($user_id, 'user_meta');
        }

        $addresses = get_user_meta($user_id, '_mumbai_saved_addresses', true);
        if (!is_array($addresses)) {
            $addresses = [];
        }

        // Verify target address exists and prevent collision with another address of the same type
        $target_index = -1;
        foreach ($addresses as $index => $address) {
            if (isset($address['id']) && (string)$address['id'] === (string)$address_id) {
                $target_index = $index;
            } elseif (isset($address['type']) && strtolower((string)$address['type']) === strtolower((string)$validated['type'])) {
                return new WP_Error(
                    'address_type_exists',
                    sprintf(
                        'Another %s address already exists. Each customer can have at most one Home and one Office address.',
                        ucfirst($validated['type'])
                    ),
                    ['status' => 400]
                );
            }
        }

        if ($target_index === -1) {
            return new WP_Error(
                'address_not_found',
                'Address not found.',
                ['status' => 404]
            );
        }

        $addresses[$target_index] = [
            'id'            => $address_id,
            'type'          => $validated['type'],
            'first_name'    => $validated['first_name'],
            'last_name'     => $validated['last_name'],
            'full_name'     => $validated['full_name'],
            'phone'         => $validated['phone'],
            'address_line1' => $validated['address_line1'],
            'address_line2' => $validated['address_line2'],
            'city'          => $validated['city'],
            'state'         => $validated['state'],
            'pincode'       => $validated['pincode'] !== '' ? $validated['pincode'] : ($addresses[$target_index]['pincode'] ?? ''),
        ];
        $updated_addr = $addresses[$target_index];

        $saved = update_user_meta($user_id, '_mumbai_saved_addresses', $addresses);
        if ($saved === false) {
            clean_user_cache($user_id);
            if (function_exists('wp_cache_delete')) {
                wp_cache_delete($user_id, 'user_meta');
            }
            $current = get_user_meta($user_id, '_mumbai_saved_addresses', true);
            if ($current !== $addresses) {
                return new WP_Error(
                    'address_update_failed',
                    'Failed to update address in database.',
                    ['status' => 500]
                );
            }
        }

        if (!empty($validated['phone'])) {
            update_user_meta($user_id, 'billing_phone', $validated['phone']);
        }
        return [
            'success'   => true,
            'message'   => 'Address updated successfully.',
            'address'   => $updated_addr,
            'addresses' => $addresses,
        ];
    } finally {
        $wpdb->get_var($wpdb->prepare('SELECT RELEASE_LOCK(%s)', $lock));
    }
}
/*
 * ─────────────────────────────────────────────
 * ADDRESSES: DELETE
 * ─────────────────────────────────────────────
 */
function mumbai_delete_address(WP_REST_Request $request)
{
    global $wpdb;
    $user_id    = absint($request->get_header('X-Mumbai-User-ID'));
    $address_id = sanitize_text_field($request->get_param('id'));
    if (!$user_id) {
        return new WP_Error(
            'missing_user_id',
            'User ID is required.',
            ['status' => 401]
        );
    }
    if (!$address_id) {
        return new WP_Error(
            'missing_address_id',
            'Address ID is required.',
            ['status' => 400]
        );
    }

    if (!isset($wpdb) || !method_exists($wpdb, 'get_var')) {
        return new WP_Error(
            'database_unavailable',
            'Database service is currently unavailable.',
            ['status' => 503]
        );
    }

    $lock = 'mumbai_addr_' . $user_id;
    $lock_res = $wpdb->get_var($wpdb->prepare('SELECT GET_LOCK(%s, 5)', $lock));
    if ($lock_res === '0' || $lock_res === 0) {
        return new WP_Error(
            'address_busy',
            'Address operation is in progress. Please retry.',
            ['status' => 429]
        );
    }
    if ($lock_res !== '1' && $lock_res !== 1) {
        return new WP_Error(
            'database_lock_failed',
            'Failed to acquire database lock.',
            ['status' => 500]
        );
    }

    try {
        // Flush WordPress user metadata cache inside lock to eliminate stale reads
        clean_user_cache($user_id);
        if (function_exists('wp_cache_delete')) {
            wp_cache_delete($user_id, 'user_meta');
        }

        $addresses = get_user_meta($user_id, '_mumbai_saved_addresses', true);
        if (!is_array($addresses)) {
            $addresses = [];
        }
        $found = false;
        foreach ($addresses as $index => $address) {
            if (isset($address['id']) && (string)$address['id'] === (string)$address_id) {
                unset($addresses[$index]);
                $found = true;
                break;
            }
        }
        if (!$found) {
            return new WP_Error(
                'address_not_found',
                'Address not found.',
                ['status' => 404]
            );
        }
        // Re-index array
        $addresses = array_values($addresses);
        $saved = update_user_meta($user_id, '_mumbai_saved_addresses', $addresses);
        if ($saved === false) {
            clean_user_cache($user_id);
            if (function_exists('wp_cache_delete')) {
                wp_cache_delete($user_id, 'user_meta');
            }
            $current = get_user_meta($user_id, '_mumbai_saved_addresses', true);
            if ($current !== $addresses) {
                return new WP_Error(
                    'address_delete_failed',
                    'Failed to delete address from database.',
                    ['status' => 500]
                );
            }
        }

        return [
            'success'   => true,
            'message'   => 'Address deleted successfully.',
            'addresses' => $addresses,
        ];
    } finally {
        $wpdb->get_var($wpdb->prepare('SELECT RELEASE_LOCK(%s)', $lock));
    }
}
/*
 * ─────────────────────────────────────────────
 * PROFILE: GET
 * ─────────────────────────────────────────────
 */
function mumbai_get_profile(WP_REST_Request $request)
{
    $user_id = absint($request->get_header('X-Mumbai-User-ID'));
    if (!$user_id) {
        return new WP_Error(
            'missing_user_id',
            'User ID is required.',
            ['status' => 401]
        );
    }
    $billing_phone = (string) get_user_meta($user_id, 'billing_phone', true);
    $verified_phone = mumbai_get_user_contact_phone($user_id);
    $is_phone_verified = mumbai_is_user_phone_verified($user_id);

    $profile = get_user_meta($user_id, '_mumbai_user_profile', true);
    if (!is_array($profile)) {
        $profile = [
            'full_name' => '',
            'phone'     => '',
        ];
    }
    if (empty($profile['full_name'])) {
        $u = get_user_by('id', $user_id);
        if ($u) {
            $first_name = (string) get_user_meta($user_id, 'first_name', true);
            $last_name = (string) get_user_meta($user_id, 'last_name', true);
            $billing_first = (string) get_user_meta($user_id, 'billing_first_name', true);
            $billing_last = (string) get_user_meta($user_id, 'billing_last_name', true);
            $full = trim("{$first_name} {$last_name}");
            $billing_full = trim("{$billing_first} {$billing_last}");
            $profile['full_name'] = $full ?: ($billing_full ?: trim((string) $u->display_name));
        }
    }
    // billing_phone is the canonical primary phone; sync it to profile
    if (!empty($billing_phone)) {
        $profile['phone'] = $billing_phone;
    }

    // Strip legacy fields from existing stored user profiles so they never leak in responses
    unset($profile['age'], $profile['secondary_phone']);

    $is_google_user = (bool) get_user_meta($user_id, '_google_sub', true);
    $profile['is_google_user'] = $is_google_user;

    return [
        'success'           => true,
        'profile'           => $profile,
        'is_google_user'    => $is_google_user,
        'is_phone_verified' => $is_phone_verified,
        'verified_phone'    => $verified_phone,
        'billing_phone'     => $billing_phone,
    ];
}
/*
 * ─────────────────────────────────────────────
 * PROFILE: SAVE (PUT)
 * ─────────────────────────────────────────────
 */
function mumbai_save_profile(WP_REST_Request $request)
{
    global $wpdb;
    // Serialize initial setup and later changes so two requests cannot both
    // observe a passwordless account and replace each other's new password.
    $lock = 'mumbai_reset_' . absint($request->get_header('X-Mumbai-User-ID'));
    if (!(int) $wpdb->get_var($wpdb->prepare('SELECT GET_LOCK(%s, 5)', $lock))) {
        return new WP_Error('profile_busy', 'Profile update is in progress. Please retry.', ['status' => 429]);
    }
    $phone_lock = '';
    try {
        $phone = mumbai_normalize_phone($request->get_param('phone'));
        if (preg_match('/^[6-9][0-9]{9}$/', $phone)) {
            $phone_lock = 'mumbai_phone_' . hash('sha256', $phone);
            $phone_lock = substr($phone_lock, 0, 64);
            if (!(int) $wpdb->get_var($wpdb->prepare('SELECT GET_LOCK(%s, 5)', $phone_lock))) {
                $phone_lock = '';
                return new WP_Error('phone_busy', 'Mobile number is being updated. Please retry.', ['status' => 429]);
            }
        }
        return mumbai_save_profile_locked($request);
    } finally {
        if ($phone_lock !== '') $wpdb->get_var($wpdb->prepare('SELECT RELEASE_LOCK(%s)', $phone_lock));
        $wpdb->get_var($wpdb->prepare('SELECT RELEASE_LOCK(%s)', $lock));
    }
}

function mumbai_save_profile_locked(WP_REST_Request $request)
{
    $user_id = absint($request->get_header('X-Mumbai-User-ID'));
    if (!$user_id) {
        return new WP_Error(
            'missing_user_id',
            'User ID is required.',
            ['status' => 401]
        );
    }
    $first_name      = sanitize_text_field($request->get_param('first_name'));
    $last_name       = sanitize_text_field($request->get_param('last_name'));
    $full_name       = sanitize_text_field($request->get_param('full_name'));
    $phone           = sanitize_text_field($request->get_param('phone'));

    if (empty($first_name) || empty($last_name)) {
        if (!empty($full_name)) {
            $parts = preg_split('/\s+/', trim($full_name));
            if (empty($first_name) && !empty($parts[0])) {
                $first_name = $parts[0];
            }
            if (empty($last_name) && count($parts) > 1) {
                $last_name = implode(' ', array_slice($parts, 1));
            }
        }
    }

    $first_name = mumbai_normalize_name($first_name);
    $last_name  = mumbai_normalize_name($last_name);

    if (empty($first_name)) {
        return new WP_Error(
            'missing_first_name',
            'First name is required.',
            ['status' => 400]
        );
    }
    if (!mumbai_is_valid_person_name($first_name)) {
        return new WP_Error(
            'invalid_first_name',
            'First name can only contain letters, spaces, hyphens, apostrophes, and periods.',
            ['status' => 400]
        );
    }

    if (empty($last_name)) {
        return new WP_Error(
            'missing_last_name',
            'Last name is required.',
            ['status' => 400]
        );
    }
    if (!mumbai_is_valid_person_name($last_name)) {
        return new WP_Error(
            'invalid_last_name',
            'Last name can only contain letters, spaces, hyphens, apostrophes, and periods.',
            ['status' => 400]
        );
    }

    $clean_full_name = trim("{$first_name} {$last_name}");

    $old_billing_phone = (string) get_user_meta($user_id, 'billing_phone', true);
    $clean_old_billing = mumbai_normalize_phone($old_billing_phone);

    // Primary Phone Rule: Rigorously enforce uniqueness across all customer accounts.
    $incoming_phone = mumbai_normalize_phone($phone);
    if (!empty($incoming_phone)) {
        if (!preg_match('/^[6-9][0-9]{9}$/', $incoming_phone)) {
            return new WP_Error(
                'invalid_phone',
                'A valid 10-digit primary mobile number starting with 6, 7, 8, or 9 is required.',
                ['status' => 400]
            );
        }

        $existing_phone_user = mumbai_get_user_by_phone($incoming_phone);
        if ($existing_phone_user && (int) $existing_phone_user->ID !== (int) $user_id) {
            return new WP_Error(
                'phone_exists',
                'This mobile number is already registered to another account. Please use a different number.',
                ['status' => 409]
            );
        }

        $clean_phone = $incoming_phone;
    } elseif (!empty($clean_old_billing)) {
        $clean_phone = $clean_old_billing;
    } else {
        return new WP_Error(
            'invalid_phone',
            'A valid 10-digit primary mobile number is required.',
            ['status' => 400]
        );
    }

    $password = $request->get_param('password');
    $password_changed = false;
    if (!empty($password)) {
        $current_password = (string) $request->get_param('current_password');
        $user_obj = get_userdata($user_id);
        if (mumbai_is_google_only_account($user_obj)) {
            return new WP_Error(
                'google_account_password_disabled',
                'Google accounts sign in with Google only and cannot set a store password.',
                ['status' => 403]
            );
        }
        // Only explicitly marked, newly created passwordless accounts qualify.
        // Missing metadata on legacy accounts must never bypass reauthentication.
        $cookie = $_COOKIE[LOGGED_IN_COOKIE] ?? '';
        $cookie_user = $cookie ? wp_validate_auth_cookie($cookie, 'logged_in') : 0;
        $cookie_parts = $cookie ? wp_parse_auth_cookie($cookie, 'logged_in') : false;
        $session = $cookie_parts && !empty($cookie_parts['token'])
            ? WP_Session_Tokens::get_instance($user_id)->get($cookie_parts['token']) : null;
        $first_password = get_user_meta($user_id, '_mumbai_has_custom_password', true) === '0'
            && (int) $cookie_user === $user_id
            && !empty($session['login']) && time() - (int) $session['login'] <= 600
            && $user_obj && in_array('customer', (array) $user_obj->roles, true)
            && !array_intersect(['administrator', 'employee', 'shop_manager'], (array) $user_obj->roles);
        if (!$first_password && (!$user_obj || empty($current_password) || !wp_check_password($current_password, $user_obj->user_pass, $user_id))) {
            return new WP_Error(
                'invalid_current_password',
                'Your current password is required and must be correct to set a new password.',
                ['status' => 403]
            );
        }
        $pw_check = mumbai_validate_password($password);
        if ($pw_check !== true) {
            return new WP_Error('weak_password', $pw_check, ['status' => 400]);
        }
        $password_changed = true;
    }

    update_user_meta($user_id, 'billing_phone', $clean_phone);

    wp_update_user([
        'ID'           => $user_id,
        'first_name'   => $first_name,
        'last_name'    => $last_name,
        'display_name' => $clean_full_name,
    ]);
    update_user_meta($user_id, 'billing_first_name', $first_name);
    update_user_meta($user_id, 'billing_last_name', $last_name);
    update_user_meta($user_id, 'shipping_first_name', $first_name);
    update_user_meta($user_id, 'shipping_last_name', $last_name);

    $profile = [
        'first_name'      => $first_name,
        'last_name'       => $last_name,
        'full_name'       => $clean_full_name,
        'phone'           => $clean_phone,
    ];
    update_user_meta($user_id, '_mumbai_user_profile', $profile);

    // Update indexed directory fields before reporting the profile save as successful.
    mumbai_sync_customer_search_index($user_id);

    $is_phone_verified = mumbai_is_user_phone_verified($user_id);
    $current_verified_phone = mumbai_get_user_contact_phone($user_id);

    $response = [
        'success'           => true,
        'message'           => 'Profile saved successfully.',
        'profile'           => $profile,
        'is_phone_verified' => $is_phone_verified,
        'verified_phone'    => $current_verified_phone,
        'billing_phone'     => (string) get_user_meta($user_id, 'billing_phone', true),
    ];

    if ($password_changed) {
        // Atomically update password, clear recovery proofs, revoke all older sessions,
        // and create the single replacement session token inside the shared per-user
        // session lock so an in-flight login cannot straddle the password change.
        wp_set_current_user($user_id);
        $expiration = time() + (30 * DAY_IN_SECONDS);

        try {
            $session_data = mumbai_with_user_session_lock($user_id, function () use ($user_id, $password, $expiration) {
                wp_set_password($password, $user_id);
                update_user_meta($user_id, '_mumbai_has_custom_password', true);
                mumbai_clear_all_password_recovery_credentials($user_id);
                mumbai_revoke_all_user_sessions_locked($user_id);
                $replacement_panel = mumbai_is_privileged_account(get_userdata($user_id)) ? null : 'customer';
                return mumbai_create_versioned_session_token($user_id, $expiration, $replacement_panel);
            });
            if (is_wp_error($session_data)) {
                return $session_data;
            }
            $session_token = $session_data['token'];
            $session_version = (int) $session_data['version'];
        } catch (\Throwable $e) {
            mumbai_log("Profile password update / replacement session failed: " . $e->getMessage());
            return new WP_Error('session_error', 'Unable to establish replacement session.', ['status' => 500]);
        }

        wp_set_auth_cookie($user_id, true, is_ssl(), $session_token);
        $logged_in_cookie = wp_generate_auth_cookie(
            $user_id,
            $expiration,
            'logged_in',
            $session_token
        );
        $_COOKIE[LOGGED_IN_COOKIE] = $logged_in_cookie;

        $response['session'] = $logged_in_cookie;
        $response['cookie_name'] = LOGGED_IN_COOKIE;
        $response['rest_nonce'] = wp_create_nonce('wp_rest');
        $response['expires_at'] = $expiration;
        $response['server_now'] = time();
        $response['session_version'] = $session_version;
        $response['session_panel'] = $session_data['panel'] ?? null;
    }

    return $response;
}
/*
 * ─────────────────────────────────────────────
 * PROFILE: CHECK COMPLETION
 * ─────────────────────────────────────────────
 */
function mumbai_check_profile_complete(WP_REST_Request $request)
{
    $user_id = absint($request->get_header('X-Mumbai-User-ID'));
    if (!$user_id) {
        return new WP_Error(
            'missing_user_id',
            'User ID is required.',
            ['status' => 401]
        );
    }
    $profile   = get_user_meta($user_id, '_mumbai_user_profile', true);
    $addresses = get_user_meta($user_id, '_mumbai_saved_addresses', true);
    if (!is_array($profile)) {
        $profile = [];
    }
    if (!is_array($addresses)) {
        $addresses = [];
    }
    $is_phone_verified = mumbai_is_user_phone_verified($user_id);
    $verified_phone = mumbai_get_user_contact_phone($user_id);

    $profile_complete =
        !empty($profile['full_name']) &&
        !empty($profile['phone']);
    $has_address = false;
    foreach ($addresses as $address) {
        if (
            isset($address['type']) &&
            in_array($address['type'], ['home', 'office'], true)
        ) {
            $has_address = true;
            break;
        }
    }
    $terms_required = mumbai_checkout_terms_required($user_id);
    $complete = $profile_complete && $has_address && !$terms_required;

    // Strip legacy fields from existing stored user profiles so they never leak in responses
    unset($profile['age'], $profile['secondary_phone']);

    return [
        'success'           => true,
        'complete'          => $complete,
        'profile_complete'  => $profile_complete,
        'address_complete'  => $has_address,
        'terms_required'    => $terms_required,
        'is_phone_verified' => $is_phone_verified,
        'verified_phone'    => $verified_phone,
        'profile'           => $profile,
        'addresses'         => $addresses,
    ];
}
/*
 * ─────────────────────────────────────────────
 * PROFILE: DELETE ACCOUNT (PERMANENT)
 * ─────────────────────────────────────────────
 *
 * Permanently deletes the authenticated customer.
 * This operation cannot be reversed.
 */
function mumbai_delete_account(WP_REST_Request $request)
{
    $user_id = absint($request->get_header('X-Mumbai-User-ID'));
    if (!$user_id) {
        return new WP_Error(
            'missing_user_id',
            'User ID is required.',
            ['status' => 401]
        );
    }
    global $wpdb;
    $has_db_lock = !empty($wpdb) && method_exists($wpdb, 'get_var');
    $lock_name = 'mumbai_delete_' . $user_id;
    if ($has_db_lock && !(int) $wpdb->get_var($wpdb->prepare('SELECT GET_LOCK(%s, 5)', $lock_name))) {
        return new WP_Error('deletion_busy', 'Confirmation is in progress. Please retry.', ['status' => 429]);
    }
    try {
        return mumbai_delete_account_locked($request);
    } finally {
        if ($has_db_lock) {
            $wpdb->get_var($wpdb->prepare('SELECT RELEASE_LOCK(%s)', $lock_name));
        }
    }
}

function mumbai_delete_account_locked(WP_REST_Request $request)
{
    /*
     * User ID has already been validated by
     * mumbai_internal_permission().
     */
    $user_id = absint(
        $request->get_header('X-Mumbai-User-ID')
    );

    if (!$user_id) {
        return new WP_Error(
            'missing_user_id',
            'User ID is required.',
            ['status' => 401]
        );
    }

    /*
     * Make sure the user still exists.
     */
    $user = get_user_by('id', $user_id);

    if (!$user) {
        return new WP_Error(
            'user_not_found',
            'User account not found.',
            ['status' => 404]
        );
    }

    // Preserve any legacy suspension before deleting user_meta. If the durable
    // store cannot be confirmed, do not delete the only remaining restriction.
    $identity_record = mumbai_get_identity_suspension_record(
        $user->user_email,
        (string) get_user_meta($user_id, '_google_sub', true)
    );
    if (is_wp_error($identity_record)) {
        return $identity_record;
    }
    $legacy_suspended = get_user_meta($user_id, '_mumbai_customer_suspended', true);
    $legacy_expires_at = (int) get_user_meta($user_id, '_mumbai_customer_suspension_expires_at', true);
    $legacy_is_active = in_array($legacy_suspended, ['yes', '1', true], true)
        && ($legacy_expires_at === 0 || time() < $legacy_expires_at);
    if ($legacy_is_active && !$identity_record) {
        $saved = mumbai_store_customer_suspension(
            $user->user_email,
            (string) get_user_meta($user_id, '_google_sub', true),
            $legacy_expires_at,
            (string) get_user_meta($user_id, '_mumbai_customer_suspension_duration', true) ?: ($legacy_expires_at === 0 ? 'permanent' : 'temporary'),
            (string) get_user_meta($user_id, '_mumbai_customer_suspension_reason', true),
            (int) get_user_meta($user_id, '_mumbai_customer_suspended_by', true)
        );
        if (is_wp_error($saved)) {
            return $saved;
        }
    }

    $delete_token = (string) $request->get_param('delete_token');
    $email_confirmed = false;
    // Customers confirm deletion with a dedicated single-use delete_account email proof bound to this authenticated user ID.
    // Password-only deletion and password-reset tokens are intentionally never accepted here.
    if ($delete_token !== '') {
        wp_cache_delete($user_id, 'user_meta');
        $hash = (string) get_user_meta($user_id, '_mumbai_delete_auth_token', true);
        $expires = (int) get_user_meta($user_id, '_mumbai_delete_auth_expires', true);
        $email_confirmed = $hash !== '' && time() <= $expires && hash_equals($hash, hash('sha256', $delete_token));
    }
    if (!$email_confirmed) {
        return new WP_Error(
            'invalid_token',
            $delete_token !== ''
                ? 'This account deletion confirmation code is invalid or has expired. Please request a new code.'
                : 'A valid email confirmation code is required to delete your account.',
            ['status' => 400]
        );
    }

    /*
     * CRITICAL SECURITY GUARD:
     * Prevent deletion of administrator, shop_manager, employee, or super_admin accounts.
     * Only customer and subscriber self-deletion is permitted.
     */
    if (user_can($user_id, 'manage_options') || is_super_admin($user_id)) {
        mumbai_log("Blocked attempt to delete administrator account {$user_id}.");
        return new WP_Error(
            'cannot_delete_admin',
            'Administrator accounts cannot be deleted through this endpoint.',
            ['status' => 403]
        );
    }

    $roles = (array) $user->roles;
    if (
        in_array('administrator', $roles, true) ||
        in_array('shop_manager', $roles, true) ||
        in_array('employee', $roles, true)
    ) {
        mumbai_log("Blocked attempt to delete privileged/staff account {$user_id}.");
        return new WP_Error(
            'forbidden_deletion',
            'Privileged and staff accounts cannot be self-deleted.',
            ['status' => 403]
        );
    }

    if (!in_array('customer', $roles, true) && !in_array('subscriber', $roles, true)) {
        return new WP_Error(
            'forbidden_deletion',
            'Only customer accounts can be self-deleted.',
            ['status' => 403]
        );
    }

    /*
     * STEP 1: Guard against in-flight / active orders and payments.
     * Reject account deletion if any order is active/in-flight (e.g. processing, packed, out-for-delivery)
     * or if a payment intent is currently in progress.
     */
    if (!function_exists('wc_get_orders')) {
        mumbai_log("Blocked account deletion for user {$user_id}: WooCommerce is unavailable.");
        return new WP_Error(
            'service_unavailable',
            'Order service is currently unavailable. Account deletion could not be safely verified.',
            ['status' => 503]
        );
    }

    $active_statuses = [
        'pending',
        'processing',
        'on-hold',
        'packed',
        'out-for-delivery',
        'dispatched',
        'in-transit',
    ];

    $active_orders = wc_get_orders([
        'customer_id' => $user_id,
        'status'      => $active_statuses,
        'limit'       => 1,
        'return'      => 'ids',
    ]);

    if (!empty($active_orders)) {
        mumbai_log("Blocked account deletion for user {$user_id}: active in-flight orders present.");
        return new WP_Error(
            'active_orders_exist',
            'Your account cannot be deleted while you have active or in-flight orders. Please wait until your orders are completed or cancelled.',
            ['status' => 400]
        );
    }

    global $wpdb;
    $intents_table = $wpdb->prefix . 'mumbai_payment_intents';
    $table_check = $wpdb->get_var($wpdb->prepare("SHOW TABLES LIKE %s", $intents_table));
    if ($table_check === $intents_table) {
        $active_intents = (int) $wpdb->get_var($wpdb->prepare(
            "SELECT COUNT(*) FROM {$intents_table} WHERE customer_id = %d AND status IN ('created', 'paid')",
            $user_id
        ));
        if ($active_intents > 0) {
            mumbai_log("Blocked account deletion for user {$user_id}: active payment intent present.");
            return new WP_Error(
                'active_orders_exist',
                'Your account cannot be deleted while a payment or order is being processed. Please wait until your order is completed.',
                ['status' => 400]
            );
        }
    }

    // All eligibility checks (role guards + active-order guard) passed under the
    // per-user mumbai_delete_ lock. Consume the single-use deletion proof now so
    // it cannot be reused by a concurrent or subsequent request.
    if ($email_confirmed) {
        delete_user_meta($user_id, '_mumbai_delete_auth_token');
        delete_user_meta($user_id, '_mumbai_delete_auth_expires');
    }

    /*
     * STEP 2
     * Destroy ALL WordPress sessions belonging
     * to this customer.
     */
    $session_manager =
        WP_Session_Tokens::get_instance($user_id);

    $session_manager->destroy_all();

    mumbai_log(
        "All sessions destroyed for user {$user_id} before account deletion."
    );

    /*
     * STEP 3
     * Load WordPress user deletion functions.
     */
    require_once ABSPATH . 'wp-admin/includes/user.php';

    /*
     * STEP 4
     * Find primary administrator ID to safely reassign any authored content.
     */
    $admin_users = get_users(['role' => 'administrator', 'number' => 1, 'orderby' => 'ID', 'order' => 'ASC']);
    $reassign_id = !empty($admin_users) ? (int) $admin_users[0]->ID : null;

    /*
     * STEP 5
     * Permanently delete the WordPress user with content reassignment FIRST.
     * If user deletion fails, historical orders remain attached so customer history is not lost.
     */
    $deleted = wp_delete_user($user_id, $reassign_id);

    if (!$deleted) {
        mumbai_log(
            "Failed to permanently delete user account {$user_id}."
        );

        return new WP_Error(
            'deletion_failed',
            'Unable to delete account. Please try again.',
            ['status' => 500]
        );
    }

    /*
     * STEP 6
     * User deletion succeeded. Disassociate historical/finalized orders from this customer ID
     * (set customer_id to 0 / guest order) so the customer's profile is unlinked
     * while statutory tax invoices & commercial records are preserved for legal compliance.
     * Uses direct SQL updates to avoid PHP memory exhaustion and max_execution_time timeouts.
     */
    $orders_table = $wpdb->prefix . 'wc_orders';
    if ($wpdb->get_var($wpdb->prepare("SHOW TABLES LIKE %s", $orders_table)) === $orders_table) {
        $wpdb->query($wpdb->prepare("UPDATE {$orders_table} SET customer_id = 0 WHERE customer_id = %d", $user_id));
    }
    $wpdb->query($wpdb->prepare(
        "UPDATE {$wpdb->postmeta} SET meta_value = '0' WHERE meta_key = '_customer_user' AND meta_value = %s",
        (string) $user_id
    ));
    if (function_exists('wc_delete_shop_order_transients')) {
        wc_delete_shop_order_transients();
    }

    /*
     * STEP 6
     * Return success to Node.js.
     */
    mumbai_log(
        "User account {$user_id} permanently deleted (reassigned to admin #{$reassign_id})."
    );

    return [
        'success' => true,
        'message' => 'Your account has been permanently deleted.',
    ];
}
/*
 * ─────────────────────────────────────────────
 * HOMEPAGE BANNERS
 * ─────────────────────────────────────────────
 * Persists and retrieves the 3 homepage promotional banners
 * stored in WordPress wp_options ('mumbai_homepage_banners').
 */
function mumbai_get_banners()
{
    global $wpdb;
    $lock = 'mumbai_banners_save';
    if (!isset($wpdb) || !method_exists($wpdb, 'get_var')) {
        return new WP_Error('db_unavailable', 'Database unavailable.', ['status' => 503]);
    }
    $locked = (int) $wpdb->get_var($wpdb->prepare('SELECT GET_LOCK(%s, 2)', $lock)) === 1;
    if (!$locked) {
        return new WP_Error(
            'lock_timeout',
            'Banner configuration is currently being updated. Please retry in a moment.',
            ['status' => 503]
        );
    }
    try {
        $bundle = get_option('mumbai_banners_bundle', null);
        if (is_array($bundle) && isset($bundle['version']) && isset($bundle['banners'])) {
            $banners = is_array($bundle['banners']) ? $bundle['banners'] : [];
            $thin_banner = isset($bundle['thin_banner']) && is_array($bundle['thin_banner']) ? $bundle['thin_banner'] : null;
            $version = (int) $bundle['version'];
        } else {
            $banners = get_option('mumbai_homepage_banners', []);
            if (!is_array($banners)) {
                $banners = [];
            }
            $thin_banner = get_option('mumbai_mobile_thin_banner', null);
            $version = (int) get_option('mumbai_banners_version', 1);
        }

        foreach ($banners as $idx => $b) {
            if (!is_array($b)) continue;
            if (!isset($b['media_type'])) {
                $banners[$idx]['media_type'] = !empty($b['video_url']) ? 'video' : 'image';
            }
            if (!array_key_exists('video_url', $b)) {
                $banners[$idx]['video_url'] = '';
            }
            if (!array_key_exists('video_media_id', $b)) {
                $banners[$idx]['video_media_id'] = null;
            }
        }

        if (!is_array($thin_banner)) {
            $thin_banner = [
                'id'             => 'thin-banner-1',
                'title'          => 'Welcome to Mumbai Collection',
                'link'           => '',
                'image'          => '/banners/welcome-thin-banner.webp',
                'media_id'       => null,
                'media_type'     => 'image',
                'video_url'      => '',
                'video_media_id' => null,
                'is_active'      => true,
            ];
        } else {
            if (!isset($thin_banner['media_type'])) {
                $thin_banner['media_type'] = !empty($thin_banner['video_url']) ? 'video' : 'image';
            }
            if (!array_key_exists('video_url', $thin_banner)) {
                $thin_banner['video_url'] = '';
            }
            if (!array_key_exists('video_media_id', $thin_banner)) {
                $thin_banner['video_media_id'] = null;
            }
        }
        return [
            'success'     => true,
            'banners'     => $banners,
            'thin_banner' => $thin_banner,
            'version'     => $version,
        ];
    } finally {
        $wpdb->get_var($wpdb->prepare('SELECT RELEASE_LOCK(%s)', $lock));
    }
}

function mumbai_save_banners(WP_REST_Request $request)
{
    global $wpdb;
    $lock = 'mumbai_banners_save';
    if (!(int) $wpdb->get_var($wpdb->prepare('SELECT GET_LOCK(%s, 5)', $lock))) {
        return new WP_Error(
            'lock_timeout',
            'Banner updates are currently being processed. Please retry.',
            ['status' => 503]
        );
    }

    try {
        $params = $request->get_json_params();
        $banners = $params['banners'] ?? null;
        $thin_banner = $params['thin_banner'] ?? null;
        $expected_version = isset($params['expected_version']) ? (int) $params['expected_version'] : null;

        $bundle = get_option('mumbai_banners_bundle', null);
        $current_version = (is_array($bundle) && isset($bundle['version']))
            ? (int) $bundle['version']
            : (int) get_option('mumbai_banners_version', 1);

        // Require expected_version to protect against accidental stale overwrites
        if ($expected_version === null) {
            return new WP_Error(
                'missing_version',
                'Banner updates require expected_version for concurrency safety.',
                ['status' => 400]
            );
        }

        // Optimistic concurrency check: ensure expected_version matches current_version
        if ($expected_version !== $current_version) {
            return new WP_Error(
                'banner_conflict',
                'Another staff member updated the banners while you were editing. Please reload and review the latest banners before saving.',
                [
                    'status'          => 409,
                    'current_version' => $current_version,
                ]
            );
        }

        $sanitized = null;
        if ($banners !== null) {
            if (!is_array($banners)) {
                return new WP_Error(
                    'invalid_banners_data',
                    'Banners must be provided as an array.',
                    ['status' => 400]
                );
            }
            if (count($banners) > 12) {
                return new WP_Error(
                    'too_many_banners',
                    'Maximum 12 homepage banners allowed.',
                    ['status' => 400]
                );
            }
            // Sanitize each banner object
            $sanitized = [];
            $used_hero_slots = [];
            foreach (array_values($banners) as $index => $b) {
                if (!is_array($b)) continue;

                $hero_slot = $b['hero_slot'] ?? ($index + 1);
                if (!is_int($hero_slot) || $hero_slot < 1 || $hero_slot > 12 || isset($used_hero_slots[$hero_slot])) {
                    return new WP_Error(
                        'invalid_hero_slot',
                        'Each hero banner must have a unique slot from 1 to 12.',
                        ['status' => 400]
                    );
                }
                $used_hero_slots[$hero_slot] = true;

                $raw_link = trim((string) ($b['link'] ?? ''));
                $safe_link = '';
                if ($raw_link !== '') {
                    if (str_starts_with($raw_link, '/')) {
                        $safe_link = '/' . ltrim(sanitize_text_field($raw_link), '/');
                    } elseif (preg_match('#^https?://#i', $raw_link)) {
                        $safe_link = esc_url_raw($raw_link, ['http', 'https']);
                    }
                }

                $d_id = !empty($b['desktop_media_id']) ? absint($b['desktop_media_id']) : null;
                $m_id = !empty($b['mobile_media_id']) ? absint($b['mobile_media_id']) : null;
                $raw_media_type = strtolower(trim((string) ($b['media_type'] ?? 'image')));
                $media_type = ($raw_media_type === 'video') ? 'video' : 'image';
                $is_active = isset($b['is_active']) ? (bool) $b['is_active'] : true;

                $desktop_image = !empty($b['desktop_image']) ? esc_url_raw($b['desktop_image']) : '';
                if ($d_id) {
                    $d_url = wp_get_attachment_url($d_id);
                    if ($d_url) {
                        $desktop_image = $d_url;
                    }
                }
                $mobile_image = !empty($b['mobile_image']) ? esc_url_raw($b['mobile_image']) : '';
                if ($m_id) {
                    $m_url = wp_get_attachment_url($m_id);
                    if ($m_url) {
                        $mobile_image = $m_url;
                    }
                }

                $video_media_id = !empty($b['video_media_id']) ? absint($b['video_media_id']) : null;
                // Never trust a client-provided video URL; only a validated WP attachment may be used.
                $video_url = '';
                if ($video_media_id) {
                    $att = get_post($video_media_id);
                    if (!$att || $att->post_type !== 'attachment' || !str_starts_with((string) $att->post_mime_type, 'video/mp4')) {
                        return new WP_Error(
                            'invalid_video_attachment',
                            'The provided video attachment ID is not a valid MP4 video.',
                            ['status' => 400]
                        );
                    }
                    $derived_video_url = wp_get_attachment_url($video_media_id);
                    if ($derived_video_url) {
                        $video_url = $derived_video_url;
                    }
                }

                if ($media_type === 'video' && !$video_media_id) {
                    return new WP_Error(
                        'missing_video_attachment',
                        'Upload a validated MP4 attachment before selecting Video mode.',
                        ['status' => 400]
                    );
                }

                if ($media_type === 'video' && $is_active) {
                    $has_valid_poster = false;
                    foreach (array_filter([$d_id, $m_id]) as $poster_candidate_id) {
                        $poster = get_post($poster_candidate_id);
                        $poster_url = wp_get_attachment_url($poster_candidate_id);
                        if ($poster && $poster->post_type === 'attachment' && strpos((string) $poster->post_mime_type, 'image/') === 0 && $poster_url) {
                            $has_valid_poster = true;
                            break;
                        }
                    }
                    if (!$has_valid_poster) {
                        return new WP_Error(
                            'invalid_video_poster',
                            'At least one uploaded poster image (desktop or mobile) is required before publishing a Hero Video banner.',
                            ['status' => 400]
                        );
                    }
                    if (!$video_media_id || !$video_url) {
                        return new WP_Error(
                            'invalid_video_attachment',
                            'A validated MP4 video attachment is required before publishing Video mode.',
                            ['status' => 400]
                        );
                    }
                }

                $sanitized[] = [
                    'id'               => !empty($b['id']) ? sanitize_text_field($b['id']) : 'banner-' . ($index + 1),
                    'hero_slot'        => $hero_slot,
                    'title'            => !empty($b['title']) ? sanitize_text_field($b['title']) : '',
                    'link'             => $safe_link,
                    'desktop_image'    => $desktop_image,
                    'desktop_media_id' => $d_id,
                    'mobile_image'     => $mobile_image,
                    'mobile_media_id'  => $m_id,
                    'media_type'       => $media_type,
                    'video_url'        => $video_url,
                    'video_media_id'   => $video_media_id,
                    'is_active'        => $is_active,
                ];
            }
        }

        $sanitized_thin = null;
        if ($thin_banner !== null && is_array($thin_banner)) {
            $raw_link = trim((string) ($thin_banner['link'] ?? ''));
            $safe_link = '';
            if ($raw_link !== '') {
                if (str_starts_with($raw_link, '/')) {
                    $safe_link = '/' . ltrim(sanitize_text_field($raw_link), '/');
                } elseif (preg_match('#^https?://#i', $raw_link)) {
                    $safe_link = esc_url_raw($raw_link, ['http', 'https']);
                }
            }

            $raw_media_type = strtolower(trim((string) ($thin_banner['media_type'] ?? 'image')));
            $media_type = ($raw_media_type === 'video') ? 'video' : 'image';

            $poster_id = !empty($thin_banner['media_id']) ? absint($thin_banner['media_id']) : null;
            $image_url = !empty($thin_banner['image']) ? esc_url_raw($thin_banner['image']) : '';
            if ($poster_id) {
                $att_url = wp_get_attachment_url($poster_id);
                if ($att_url) {
                    $image_url = $att_url;
                }
            }

            $video_media_id = !empty($thin_banner['video_media_id']) ? absint($thin_banner['video_media_id']) : null;
            // Never trust a client-provided video URL; only a validated WP attachment may be used.
            $video_url = '';
            if ($video_media_id) {
                $att = get_post($video_media_id);
                if (!$att || $att->post_type !== 'attachment' || !str_starts_with($att->post_mime_type, 'video/mp4')) {
                    return new WP_Error(
                        'invalid_video_attachment',
                        'The provided video attachment ID is not a valid MP4 video.',
                        ['status' => 400]
                    );
                }
                $derived_video_url = wp_get_attachment_url($video_media_id);
                if ($derived_video_url) {
                    $video_url = $derived_video_url;
                }
            }

            if ($media_type === 'video' && !$video_media_id) {
                return new WP_Error(
                    'missing_video_attachment',
                    'Upload a validated MP4 attachment before selecting Video mode.',
                    ['status' => 400]
                );
            }

            if ($media_type === 'video' && !empty($thin_banner['is_active'])) {
                $poster = $poster_id ? get_post($poster_id) : null;
                $poster_url = $poster_id ? wp_get_attachment_url($poster_id) : false;
                if (!$poster || $poster->post_type !== 'attachment' || strpos((string) $poster->post_mime_type, 'image/') !== 0 || !$poster_url) {
                    return new WP_Error(
                        'invalid_video_poster',
                        'An uploaded poster image is required before publishing Video mode.',
                        ['status' => 400]
                    );
                }
                if (!$video_media_id || !$video_url) {
                    return new WP_Error(
                        'invalid_video_attachment',
                        'A validated MP4 video attachment is required before publishing Video mode.',
                        ['status' => 400]
                    );
                }
            }

            $sanitized_thin = [
                'id'             => !empty($thin_banner['id']) ? sanitize_text_field($thin_banner['id']) : 'thin-banner-1',
                'title'          => !empty($thin_banner['title']) ? sanitize_text_field($thin_banner['title']) : 'Welcome to Mumbai Collection',
                'link'           => $safe_link,
                'image'          => $image_url,
                'media_id'       => $poster_id,
                'media_type'     => $media_type,
                'video_url'      => $video_url,
                'video_media_id' => $video_media_id,
                'is_active'      => isset($thin_banner['is_active']) ? (bool) $thin_banner['is_active'] : true,
            ];
        }

        // Track all attachment IDs modified during this transaction for cache cleanup
        $modified_media_ids = [];
        if ($sanitized !== null) {
            foreach ($sanitized as $b) {
                if (!empty($b['desktop_media_id'])) $modified_media_ids[] = absint($b['desktop_media_id']);
                if (!empty($b['mobile_media_id'])) $modified_media_ids[] = absint($b['mobile_media_id']);
                if (!empty($b['video_media_id'])) $modified_media_ids[] = absint($b['video_media_id']);
            }
        }
        if ($sanitized_thin !== null) {
            if (!empty($sanitized_thin['media_id'])) $modified_media_ids[] = absint($sanitized_thin['media_id']);
            if (!empty($sanitized_thin['video_media_id'])) $modified_media_ids[] = absint($sanitized_thin['video_media_id']);
        }
        $modified_media_ids = array_unique(array_filter($modified_media_ids));

        $purge_banner_caches = function () use ($modified_media_ids) {
            if (function_exists('wp_cache_delete')) {
                wp_cache_delete('mumbai_homepage_banners', 'options');
                wp_cache_delete('mumbai_mobile_thin_banner', 'options');
                wp_cache_delete('mumbai_banners_bundle', 'options');
                wp_cache_delete('mumbai_banners_version', 'options');
                wp_cache_delete('alloptions', 'options');
                wp_cache_delete('notoptions', 'options');
            }
            if (function_exists('clean_post_cache') && !empty($modified_media_ids)) {
                foreach ($modified_media_ids as $m_id) {
                    clean_post_cache($m_id);
                }
            }
        };

        // All persistence writes are wrapped in an atomic database transaction
        if ($wpdb->query('START TRANSACTION') === false) {
            return new WP_Error(
                'transaction_start_failed',
                'Failed to start database transaction for banner persistence.',
                ['status' => 503]
            );
        }

        try {
            $write_option = static function ($key, $value) use ($wpdb) {
                $wpdb->last_error = '';
                $result = update_option($key, $value, false);
                if ($wpdb->last_error !== '') {
                    throw new RuntimeException('Banner option write failed.');
                }
                if ($result === false) {
                    $stored = $wpdb->get_var($wpdb->prepare("SELECT option_value FROM {$wpdb->options} WHERE option_name = %s", $key));
                    if ($wpdb->last_error !== '' || $stored === null || (string) $stored !== (string) maybe_serialize($value)) {
                        throw new RuntimeException('Banner option write failed.');
                    }
                }
            };
            $mark_attached = static function ($id) use ($wpdb) {
                $wpdb->last_error = '';
                $result = update_post_meta($id, '_mumbai_upload_status', 'attached');
                if ($wpdb->last_error !== '') {
                    throw new RuntimeException('Banner attachment update failed.');
                }
                if ($result === false) {
                    $stored = $wpdb->get_var($wpdb->prepare("SELECT meta_value FROM {$wpdb->postmeta} WHERE post_id = %d AND meta_key = %s LIMIT 1", $id, '_mumbai_upload_status'));
                    if ($wpdb->last_error !== '' || $stored !== 'attached') {
                        throw new RuntimeException('Banner attachment update failed.');
                    }
                }
            };
            if ($sanitized !== null) {
                $write_option('mumbai_homepage_banners', $sanitized);
                foreach ($sanitized as $b) {
                    if (!empty($b['desktop_media_id'])) {
                        $mark_attached($b['desktop_media_id']);
                    }
                    if (!empty($b['mobile_media_id'])) {
                        $mark_attached($b['mobile_media_id']);
                    }
                    if (!empty($b['video_media_id'])) {
                        $mark_attached($b['video_media_id']);
                    }
                }
            } else {
                $sanitized = get_option('mumbai_homepage_banners', []);
            }

            if ($sanitized_thin !== null) {
                $write_option('mumbai_mobile_thin_banner', $sanitized_thin);
                if (!empty($sanitized_thin['media_id'])) {
                    $mark_attached($sanitized_thin['media_id']);
                }
                if (!empty($sanitized_thin['video_media_id'])) {
                    $mark_attached($sanitized_thin['video_media_id']);
                }
            } else {
                $sanitized_thin = get_option('mumbai_mobile_thin_banner', null);
            }

            $new_version = $current_version + 1;
            $new_bundle = [
                'version'     => $new_version,
                'banners'     => $sanitized,
                'thin_banner' => $sanitized_thin,
                'updated_at'  => time(),
            ];

            $write_option('mumbai_banners_bundle', $new_bundle);
            $write_option('mumbai_banners_version', $new_version);

            if ($wpdb->query('COMMIT') === false) {
                $wpdb->query('ROLLBACK');
                $purge_banner_caches();
                return new WP_Error(
                    'transaction_commit_failed',
                    'Failed to commit banner changes to WordPress database.',
                    ['status' => 500]
                );
            }
        } catch (Throwable $writeErr) {
            $wpdb->query('ROLLBACK');
            $purge_banner_caches();
            throw $writeErr;
        }

        // Post-commit authoritative verification: flush cache and inspect MySQL row directly
        $purge_banner_caches();
        $db_raw = $wpdb->get_var($wpdb->prepare(
            "SELECT option_value FROM {$wpdb->options} WHERE option_name = %s",
            'mumbai_banners_bundle'
        ));
        $db_bundle = maybe_unserialize($db_raw);
        if (!is_array($db_bundle) || (int) ($db_bundle['version'] ?? 0) !== $new_version) {
            return new WP_Error(
                'version_verification_failed',
                'Committed banner version could not be confirmed in database options table.',
                ['status' => 500]
            );
        }

        return [
            'success'     => true,
            'message'     => 'Banners saved successfully in WordPress.',
            'banners'     => $sanitized,
            'thin_banner' => $sanitized_thin,
            'version'     => $new_version,
        ];
    } finally {
        $wpdb->get_var($wpdb->prepare('SELECT RELEASE_LOCK(%s)', $lock));
    }
}

/*
 * ─────────────────────────────────────────────
 * LOCAL STORE: OPTIONAL POSTCODE / PIN CODE
 * ─────────────────────────────────────────────
 * Mumbai Collection delivers exclusively to 4 local zones in Vasai & Nallasopara (MH).
 * Pin codes are not required from customers.
 */
add_filter('woocommerce_default_address_fields', function ($fields) {
    if (isset($fields['postcode'])) {
        $fields['postcode']['required'] = false;
    }
    return $fields;
});

add_filter('woocommerce_billing_fields', function ($fields) {
    if (isset($fields['billing_postcode'])) {
        $fields['billing_postcode']['required'] = false;
    }
    return $fields;
});

add_filter('woocommerce_shipping_fields', function ($fields) {
    if (isset($fields['shipping_postcode'])) {
        $fields['shipping_postcode']['required'] = false;
    }
    return $fields;
});

add_filter('woocommerce_get_country_locale', function ($locales) {
    if (isset($locales['IN']['postcode'])) {
        $locales['IN']['postcode']['required'] = false;
    }
    return $locales;
});

/*
 * ─────────────────────────────────────────────
 * LOCAL STORE: MINIMUM ORDER VALUE (₹500 PRODUCT SUBTOTAL)
 * ─────────────────────────────────────────────
 * Enforces a ₹500 minimum product subtotal across WooCommerce and Store API.
 * Delivery charges do NOT count toward this ₹500 minimum.
 */
add_action('woocommerce_store_api_checkout_update_order_from_request', function ($order, $request) {
    if ($request->get_method() === 'POST') {
        if ($order->get_payment_method() === 'cod') {
            throw new \Automattic\WooCommerce\StoreApi\Exceptions\RouteException('PAYMENT_METHOD_UNAVAILABLE', 'Cash on delivery is no longer available. Please pay online.', 400);
        }
        $expected = $request->get_header('x_mumbai_expected_total');
        if ($expected !== '' && $expected !== null) {
            if (!preg_match('/^(0|[1-9][0-9]{0,11})$/D', (string) $expected)) {
                throw new \Automattic\WooCommerce\StoreApi\Exceptions\RouteException('invalid_checkout_total', 'Please review your cart before continuing.', 400);
            }
            $actual = (int) round((float) $order->get_total() * 100);
            if ((int) $expected !== $actual) {
                throw new \Automattic\WooCommerce\StoreApi\Exceptions\RouteException('woocommerce_rest_checkout_total_mismatch', 'Your total changed. Please review your cart before continuing.', 409);
            }
        }
    }
    $items_subtotal = 0;
    foreach ($order->get_items() as $item) {
        $items_subtotal += (float) $item->get_subtotal();
    }

    $min_order_threshold = (float) get_option('mumbai_minimum_order_value', 1);
    if ($items_subtotal < $min_order_threshold) {
        $shortfall = $min_order_threshold - $items_subtotal;
        $shortfall_formatted = (floor($shortfall) == $shortfall) ? number_format($shortfall, 0) : number_format($shortfall, 2);
        $min_formatted = (floor($min_order_threshold) == $min_order_threshold) ? number_format($min_order_threshold, 0) : number_format($min_order_threshold, 2);
        throw new \Automattic\WooCommerce\StoreApi\Exceptions\RouteException(
            'woocommerce_rest_min_order_value',
            sprintf('Add ₹%s more to reach the minimum order value of ₹%s.', $shortfall_formatted, $min_formatted),
            400
        );
    }

    // Enforce verified mobile phone and active suspension check on customer account before allowing order creation
    $customer_id = $order->get_customer_id();
    if ($customer_id > 0) {
        if (function_exists('mumbai_is_customer_suspended') && mumbai_is_customer_suspended($customer_id)) {
            throw new \Automattic\WooCommerce\StoreApi\Exceptions\RouteException(
                'CUSTOMER_SUSPENDED',
                'Your account is currently suspended and you cannot place new orders.',
                403
            );
        }
        if (!mumbai_is_user_phone_verified($customer_id)) {
            throw new \Automattic\WooCommerce\StoreApi\Exceptions\RouteException(
                'woocommerce_rest_phone_unverified',
                'Please enter your mobile number in your profile before placing an order.',
                403
            );
        }
    }
}, 10, 2);

add_filter('woocommerce_available_payment_gateways', function ($gateways) {
    if (defined('REST_REQUEST') && REST_REQUEST) {
        unset($gateways['cod']);
    }
    return $gateways;
});

add_action('rest_api_init', function () {
    register_rest_route('mumbai-auth/v1', '/checkout-total-capability', [
        'methods' => 'GET',
        'permission_callback' => '__return_true',
        'callback' => function () { return rest_ensure_response(['version' => 1]); },
    ]);
});

add_action('woocommerce_check_cart_items', function () {
    if (WC()->cart) {
        $subtotal = (float) WC()->cart->get_subtotal();
        $min_order_threshold = (float) get_option('mumbai_minimum_order_value', 1);
        if ($subtotal < $min_order_threshold) {
            $shortfall = $min_order_threshold - $subtotal;
            $shortfall_formatted = (floor($shortfall) == $shortfall) ? number_format($shortfall, 0) : number_format($shortfall, 2);
            $min_formatted = (floor($min_order_threshold) == $min_order_threshold) ? number_format($min_order_threshold, 0) : number_format($min_order_threshold, 2);
            wc_add_notice(
                sprintf('Add ₹%s more to reach the minimum order value of ₹%s.', $shortfall_formatted, $min_formatted),
                'error'
            );
        }
    }
});

/*
 * ─────────────────────────────────────────────
 * WOOCOMMERCE EMAIL NOTIFICATIONS CONFIGURATION
 * ─────────────────────────────────────────────
 * Mutes routine administrative emails sent to the store owner / admin mailbox:
 *   - New Order (new_order)
 *   - Cancelled Order (cancelled_order)
 *   - Failed Order (failed_order)
 *   - Low Stock (low_stock)
 *   - No Stock (no_stock)
 *   - Backorder (backorder)
 * These operational events are already actively monitored in the dedicated
 * Admin and Employee panels.
 *
 * All customer transactional emails (order processing, order completed, on-hold,
 * customer invoice, notes, refunds, account welcome, password reset) REMAIN
 * ENABLED and addressed to the customer's registered/billing email.
 */

// 1. Disable routine admin order notifications via recipient & enabled filters
$mumbai_admin_email_types = ['new_order', 'cancelled_order', 'failed_order'];
foreach ($mumbai_admin_email_types as $mumbai_email_id) {
    add_filter("woocommerce_email_recipient_{$mumbai_email_id}", '__return_empty_string', 99, 3);
    add_filter("woocommerce_email_enabled_{$mumbai_email_id}", '__return_false', 99, 3);
}

// 2. Disable routine admin stock & inventory notifications via recipient filters
add_filter('woocommerce_email_recipient_low_stock', '__return_empty_string', 99, 2);
add_filter('woocommerce_email_recipient_no_stock', '__return_empty_string', 99, 2);
add_filter('woocommerce_email_recipient_backorder', '__return_empty_string', 99, 2);

// 3. Prevent WooCommerce stock notification checks from querying recipients or triggering mail
add_filter('pre_option_woocommerce_notify_low_stock', function () { return 'no'; }, 99);
add_filter('pre_option_woocommerce_notify_no_stock', function () { return 'no'; }, 99);
add_filter('pre_option_woocommerce_stock_email_recipient', '__return_empty_string', 99);

// 4. Fallback safeguard on WooCommerce email classes registration:
// Ensures any routine non-customer (admin) email is disabled while strictly preserving customer emails
add_filter('woocommerce_email_classes', function ($emails) {
    if (!is_array($emails)) {
        return $emails;
    }
    foreach ($emails as $email) {
        if (is_object($email) && method_exists($email, 'is_customer_email')) {
            // Strictly target admin emails; never touch customer transactional emails
            if (!$email->is_customer_email()) {
                $email->enabled = 'no';
                $email->recipient = '';
            }
        }
    }
    return $emails;
}, 99, 1);

/*
 * ─────────────────────────────────────────────
 * EMAIL OTP ENDPOINTS
 * ─────────────────────────────────────────────
 */

function mumbai_get_user_by_phone($phone) {
    if (empty($phone)) return null;
    $clean_phone = mumbai_normalize_phone($phone);
    if (empty($clean_phone)) return null;

    // Older WooCommerce records may store phones in display formats such as
    // "+91 73399-51567" or "0 73399 51567". Compare their digit-only suffix
    // instead of relying on an exact user-meta match, which would let those
    // existing numbers be claimed again in the normalized registration flow.
    global $wpdb;
    $digits_only_meta = "REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(meta_value, '+', ''), ' ', ''), '-', ''), '(', ''), ')', ''), '.', ''), '/', ''), CHAR(9), '')";
    $sql = $wpdb->prepare(
        "SELECT user_id
         FROM (
             SELECT user_id, {$digits_only_meta} AS normalized_phone
             FROM {$wpdb->usermeta}
             WHERE meta_key = %s
         ) AS phone_meta
         WHERE RIGHT(normalized_phone, 10) = %s
           AND (
               CHAR_LENGTH(normalized_phone) = 10
               OR (CHAR_LENGTH(normalized_phone) = 11 AND LEFT(normalized_phone, 1) = '0')
               OR (CHAR_LENGTH(normalized_phone) = 12 AND LEFT(normalized_phone, 2) = '91')
           )
         ORDER BY user_id ASC
         LIMIT 1",
        'billing_phone',
        $clean_phone
    );
    $user_id = (int) $wpdb->get_var($sql);

    // Fallback 1: Check users table for user_login match (e.g. registered with phone)
    if (!$user_id) {
        $user_by_login = $wpdb->get_var($wpdb->prepare(
            "SELECT ID FROM {$wpdb->users}
             WHERE user_login = %s OR user_login = %s OR user_login = %s
             ORDER BY ID ASC LIMIT 1",
            $clean_phone,
            '+91' . $clean_phone,
            '91' . $clean_phone
        ));
        if ($user_by_login) {
            $user_id = (int) $user_by_login;
        }
    }

    // Fallback 2: Check _mumbai_user_profile meta
    if (!$user_id) {
        $like_phone = '%' . $wpdb->esc_like('"phone";s:10:"' . $clean_phone . '"') . '%';
        $user_by_profile = $wpdb->get_var($wpdb->prepare(
            "SELECT user_id FROM {$wpdb->usermeta}
             WHERE meta_key = '_mumbai_user_profile' AND meta_value LIKE %s
             ORDER BY user_id ASC LIMIT 1",
            $like_phone
        ));
        if ($user_by_profile) {
            $user_id = (int) $user_by_profile;
        }
    }

    // Fallback 3: Check indexed customer search table if available
    if (!$user_id) {
        $table_search = $wpdb->prefix . 'mumbai_customer_search';
        if ($wpdb->get_var("SHOW TABLES LIKE '{$table_search}'") === $table_search) {
            $user_by_search = $wpdb->get_var($wpdb->prepare(
                "SELECT customer_id FROM {$table_search}
                 WHERE phone_digits = %s
                 ORDER BY customer_id ASC LIMIT 1",
                $clean_phone
            ));
            if ($user_by_search) {
                $user_id = (int) $user_by_search;
            }
        }
    }

    return $user_id > 0 ? get_user_by('id', $user_id) : null;
}

/**
 * REST Endpoint: Check phone number availability across all accounts
 */
function mumbai_check_phone_availability(WP_REST_Request $request) {
    $raw_phone = sanitize_text_field($request->get_param('phone'));
    $user_id = absint($request->get_header('X-Mumbai-User-ID'));
    if (empty($raw_phone)) {
        return new WP_Error(
            'missing_phone',
            'Phone number is required.',
            ['status' => 400]
        );
    }
    $clean_phone = mumbai_normalize_phone($raw_phone);
    if (!preg_match('/^[6-9][0-9]{9}$/', $clean_phone)) {
        return rest_ensure_response([
            'success'   => false,
            'available' => false,
            'exists'    => false,
            'message'   => 'Please enter a valid 10-digit Indian mobile number starting with 6, 7, 8, or 9.',
        ]);
    }
    $existing_user = mumbai_get_user_by_phone($clean_phone);
    if ($existing_user && (int) $existing_user->ID !== (int) $user_id) {
        return rest_ensure_response([
            'success'   => true,
            'available' => false,
            'exists'    => true,
            'message'   => 'This mobile number is already registered to another account. Please use a different number.',
        ]);
    }
    return rest_ensure_response([
        'success'   => true,
        'available' => true,
        'exists'    => false,
        'message'   => 'Mobile number is available.',
    ]);
}

function mumbai_otp_store(WP_REST_Request $request) {
    $purpose = sanitize_text_field($request->get_param('purpose'));
    $phone = sanitize_text_field($request->get_param('phone'));
    $otp_hash = sanitize_text_field($request->get_param('otp_hash'));
    $user_id = (int) $request->get_param('user_id');

    if (!$otp_hash || !in_array($purpose, ['reset_password', 'register', 'delete_account'], true)) {
        return new WP_Error('invalid_params', 'Missing required parameters.', ['status' => 400]);
    }
    if ($purpose !== 'delete_account' && !$phone) {
        return new WP_Error('invalid_params', 'Missing required parameters.', ['status' => 400]);
    }

    if ($purpose === 'delete_account') {
        if ($user_id <= 0) {
            return new WP_Error('auth_required', 'Authentication is required to request an account deletion code.', ['status' => 401]);
        }
        $user = get_user_by('id', $user_id);
        if (!$user) {
            return new WP_Error('user_not_found', 'Account not found.', ['status' => 404]);
        }
        $roles = (array) $user->roles;
        if (mumbai_is_privileged_account($user) || (!in_array('customer', $roles, true) && !in_array('subscriber', $roles, true))) {
            return new WP_Error('forbidden_deletion', 'Only customer accounts can be self-deleted.', ['status' => 403]);
        }

        global $wpdb;
        $has_db_lock = !empty($wpdb) && method_exists($wpdb, 'get_var');
        $lock_name = 'mumbai_del_otp_' . $user->ID;
        if ($has_db_lock && !(int) $wpdb->get_var($wpdb->prepare('SELECT GET_LOCK(%s, 5)', $lock_name))) {
            return new WP_Error('otp_busy', 'Request in progress, please retry.', ['status' => 429]);
        }
        try {
            $last_request = (int) get_user_meta($user->ID, '_mumbai_last_delete_otp_request', true);
            if ($last_request && (time() - $last_request) < 60) {
                return new WP_Error('rate_limit', 'Please wait 60 seconds before requesting a new deletion code.', ['status' => 429]);
            }

            update_user_meta($user->ID, '_mumbai_last_delete_otp_request', time());
            update_user_meta($user->ID, '_mumbai_delete_otp_hash', $otp_hash);
            update_user_meta($user->ID, '_mumbai_delete_otp_expires', time() + 300);
            update_user_meta($user->ID, '_mumbai_delete_otp_attempts', 0);
        } finally {
            if ($has_db_lock) {
                $wpdb->get_var($wpdb->prepare('SELECT RELEASE_LOCK(%s)', $lock_name));
            }
        }

        return [
            'success'    => true,
            'message'    => 'Account deletion confirmation code stored.',
            'user_found' => true,
            'email'      => $user->user_email,
            'name'       => $user->display_name,
        ];
    }

    if ($purpose === 'register') {
        if (!is_email($phone)) {
            return new WP_Error('invalid_email', 'Please enter a valid email address.', ['status' => 400]);
        }
        global $wpdb;
        $has_db_lock = !empty($wpdb) && method_exists($wpdb, 'get_var');
        $registration_lock = 'mumbai_reg_' . md5(strtolower(trim($phone)));
        if ($has_db_lock && (int) $wpdb->get_var($wpdb->prepare('SELECT GET_LOCK(%s, 5)', $registration_lock)) !== 1) {
            return new WP_Error('registration_busy', 'Registration is in progress. Please retry.', ['status' => 429]);
        }
        try {
        $existing = get_user_by('email', $phone);
        if ($existing) {
            return new WP_Error('email_exists', 'An account with this email already exists. Please sign in.', ['status' => 409]);
        }
        $norm_email = strtolower(trim($phone));
        $last_request = (int) get_transient('_mumbai_last_reg_otp_' . md5($norm_email));
        if ($last_request && (time() - $last_request) < 60) {
            return new WP_Error('rate_limit', 'Please wait 60 seconds before requesting a new code.', ['status' => 429]);
        }

        set_transient('_mumbai_last_reg_otp_' . md5($norm_email), time(), 60);
        set_transient('_mumbai_reg_otp_' . md5($norm_email), [
            'hash'     => $otp_hash,
            'expires'  => time() + 300,
            'attempts' => 0,
        ], 300);

        return [
            'success'    => true,
            'message'    => 'Verification code sent.',
            'user_found' => false,
            'email'      => $phone,
            'name'       => '',
        ];
        } finally {
            if ($has_db_lock) {
                $wpdb->get_var($wpdb->prepare('SELECT RELEASE_LOCK(%s)', $registration_lock));
            }
        }
    }

    $generic_success = [
        'success' => true,
        'message' => is_email($phone)
            ? 'If an account is registered with this email, an OTP has been sent.'
            : 'If the number is registered, an OTP has been sent.',
    ];

    $user = null;
    if ($purpose === 'reset_password') {
        if (is_email($phone)) {
            $user = get_user_by('email', $phone);
        } else {
            $user = mumbai_get_user_by_phone($phone);
        }
        if (!$user || mumbai_is_privileged_account($user) || mumbai_is_google_only_account($user)) {
            if ($user) {
                mumbai_log("Blocked storefront OTP password reset store for user {$user->ID}");
            }
            return array_merge($generic_success, ['user_found' => false]);
        }
    }

    global $wpdb;
    $has_db_lock = !empty($wpdb) && method_exists($wpdb, 'get_var');
    $lock_name = 'mumbai_reset_' . (int) $user->ID;
    if ($has_db_lock) {
        $got_lock = (int) $wpdb->get_var($wpdb->prepare("SELECT GET_LOCK(%s, 5)", $lock_name));
        if (!$got_lock) {
            return new WP_Error('lock_timeout', 'Password reset in progress, please retry.', ['status' => 429]);
        }
    }

    try {
        if (function_exists('wp_cache_delete')) {
            wp_cache_delete($user->ID, 'user_meta');
        }
        $last_request = (int) get_user_meta($user->ID, '_mumbai_last_otp_request', true);
        if ($last_request && (time() - $last_request) < 60) {
            if ($purpose === 'reset_password') return array_merge($generic_success, ['user_found' => true, 'rate_limited' => true]);
            return new WP_Error('rate_limit', 'Please wait 60 seconds before requesting a new OTP.', ['status' => 429]);
        }

        $cred_ver = mumbai_get_credential_version($user->ID);
        update_user_meta($user->ID, '_mumbai_last_otp_request', time());
        update_user_meta($user->ID, '_mumbai_otp_hash', $otp_hash);
        update_user_meta($user->ID, '_mumbai_otp_expires', time() + 300);
        update_user_meta($user->ID, '_mumbai_otp_attempts', 0);
        update_user_meta($user->ID, '_mumbai_otp_purpose', $purpose);
        update_user_meta($user->ID, '_mumbai_otp_pending_phone', $phone);
        update_user_meta($user->ID, '_mumbai_otp_cred_ver', $cred_ver);
    } finally {
        if ($has_db_lock) {
            $wpdb->query($wpdb->prepare("SELECT RELEASE_LOCK(%s)", $lock_name));
        }
    }

    return $purpose === 'reset_password' ? array_merge($generic_success, [
        'user_found' => true,
        'email'      => $user->user_email,
        'name'       => $user->display_name,
    ]) : [
        'success'    => true,
        'message'    => 'OTP stored successfully.',
        'user_found' => true,
        'email'      => $user->user_email,
        'name'       => $user->display_name,
    ];
}

function mumbai_otp_invalidate(WP_REST_Request $request) {
    $purpose = sanitize_text_field($request->get_param('purpose'));
    $phone = sanitize_text_field($request->get_param('phone'));
    $user_id = (int) $request->get_param('user_id');
    $expected_hash = (string) $request->get_param('otp_hash');

    if ($purpose === 'register') {
        if ($phone) {
            $norm_email = strtolower(trim($phone));
            global $wpdb;
            $has_db_lock = !empty($wpdb) && method_exists($wpdb, 'get_var');
            $lock = 'mumbai_reg_' . md5($norm_email);
            if ($has_db_lock && (int) $wpdb->get_var($wpdb->prepare('SELECT GET_LOCK(%s, 5)', $lock)) !== 1) {
                return new WP_Error('registration_busy', 'Registration is in progress. Please retry.', ['status' => 429]);
            }
            try {
                $stored = get_transient('_mumbai_reg_otp_' . md5($norm_email));
                if ($expected_hash !== '' && is_array($stored) && !empty($stored['hash']) && hash_equals((string) $stored['hash'], $expected_hash)) {
                    delete_transient('_mumbai_reg_otp_' . md5($norm_email));
                    delete_transient('_mumbai_last_reg_otp_' . md5($norm_email));
                }
            } finally {
                if ($has_db_lock) {
                    $wpdb->get_var($wpdb->prepare('SELECT RELEASE_LOCK(%s)', $lock));
                }
            }
        }
        return ['success' => true];
    }

    if ($purpose === 'delete_account') {
        if ($user_id > 0) {
            $stored_hash = (string) get_user_meta($user_id, '_mumbai_delete_otp_hash', true);
            if ($expected_hash === '' || ($stored_hash !== '' && hash_equals($stored_hash, $expected_hash))) {
                delete_user_meta($user_id, '_mumbai_delete_otp_hash');
                delete_user_meta($user_id, '_mumbai_delete_otp_expires');
                delete_user_meta($user_id, '_mumbai_delete_otp_attempts');
                delete_user_meta($user_id, '_mumbai_last_delete_otp_request');
            }
        }
        return ['success' => true];
    }

    $user = null;
    if ($purpose === 'reset_password') {
        if (is_email($phone)) {
            $user = get_user_by('email', $phone);
        } else {
            $user = mumbai_get_user_by_phone($phone);
        }
    } else if ($user_id) {
        $user = get_user_by('id', $user_id);
    }

    if ($user) {
        $stored_hash = (string) get_user_meta($user->ID, '_mumbai_otp_hash', true);
        if ($expected_hash === '' || ($stored_hash !== '' && hash_equals($stored_hash, $expected_hash))) {
            delete_user_meta($user->ID, '_mumbai_otp_hash');
            delete_user_meta($user->ID, '_mumbai_otp_expires');
            delete_user_meta($user->ID, '_mumbai_otp_attempts');
            delete_user_meta($user->ID, '_mumbai_otp_purpose');
            delete_user_meta($user->ID, '_mumbai_otp_pending_phone');
            delete_user_meta($user->ID, '_mumbai_otp_cred_ver');
            delete_user_meta($user->ID, '_mumbai_last_otp_request');
        }
    }

    return ['success' => true];
}

function mumbai_otp_verify(WP_REST_Request $request) {
    if ($request->get_param('purpose') !== 'register') {
        return mumbai_otp_verify_locked($request);
    }
    global $wpdb;
    $lock = 'mumbai_reg_' . md5(strtolower(trim((string) $request->get_param('phone'))));
    if (!(int) $wpdb->get_var($wpdb->prepare('SELECT GET_LOCK(%s, 5)', $lock))) {
        return new WP_Error('verification_busy', 'Verification is in progress. Please retry.', ['status' => 429]);
    }
    try {
        return mumbai_otp_verify_locked($request);
    } finally {
        $wpdb->get_var($wpdb->prepare('SELECT RELEASE_LOCK(%s)', $lock));
    }
}

function mumbai_otp_verify_locked(WP_REST_Request $request) {
    $purpose = sanitize_text_field($request->get_param('purpose'));
    $phone = sanitize_text_field($request->get_param('phone'));
    $otp_hash = sanitize_text_field($request->get_param('otp_hash'));
    $user_id = (int) $request->get_param('user_id');

    if (!$otp_hash || !in_array($purpose, ['reset_password', 'register', 'delete_account'], true)) {
        return new WP_Error('invalid_params', 'Missing required parameters.', ['status' => 400]);
    }
    if ($purpose !== 'delete_account' && !$phone) {
        return new WP_Error('invalid_params', 'Missing required parameters.', ['status' => 400]);
    }

    if ($purpose === 'delete_account') {
        if ($user_id <= 0) {
            return new WP_Error('auth_required', 'Authentication is required to verify an account deletion code.', ['status' => 401]);
        }
        $user = get_user_by('id', $user_id);
        $roles = $user ? (array) $user->roles : [];
        if (!$user || mumbai_is_privileged_account($user) || (!in_array('customer', $roles, true) && !in_array('subscriber', $roles, true))) {
            return new WP_Error('invalid_otp', 'Invalid or expired confirmation code.', ['status' => 400]);
        }

        global $wpdb;
        $has_db_lock = !empty($wpdb) && method_exists($wpdb, 'get_var');
        $lock_name = 'mumbai_delete_' . (int) $user->ID;
        if ($has_db_lock) {
            $got_lock = (int) $wpdb->get_var($wpdb->prepare("SELECT GET_LOCK(%s, 5)", $lock_name));
            if (!$got_lock) {
                return new WP_Error('lock_timeout', 'Verification in progress, please retry.', ['status' => 429]);
            }
        }

        try {
            if (function_exists('clean_user_cache')) {
                clean_user_cache($user->ID);
            }
            if (function_exists('wp_cache_delete')) {
                wp_cache_delete($user->ID, 'user_meta');
            }

            $stored_hash = (string) get_user_meta($user->ID, '_mumbai_delete_otp_hash', true);
            $expires = (int) get_user_meta($user->ID, '_mumbai_delete_otp_expires', true);
            $attempts = (int) get_user_meta($user->ID, '_mumbai_delete_otp_attempts', true);

            if ($stored_hash === '' || time() > $expires) {
                return new WP_Error('expired_otp', 'Confirmation code has expired. Please request a new code.', ['status' => 400]);
            }

            if ($attempts >= 5) {
                delete_user_meta($user->ID, '_mumbai_delete_otp_hash');
                delete_user_meta($user->ID, '_mumbai_delete_otp_expires');
                return new WP_Error('max_attempts', 'Too many failed attempts. Please request a new confirmation code.', ['status' => 429]);
            }

            if (!hash_equals($stored_hash, $otp_hash)) {
                update_user_meta($user->ID, '_mumbai_delete_otp_attempts', $attempts + 1);
                return new WP_Error('invalid_otp', 'Invalid confirmation code.', ['status' => 400]);
            }

            // Success! Clear deletion OTP state and issue a dedicated single-use delete_token.
            delete_user_meta($user->ID, '_mumbai_delete_otp_hash');
            delete_user_meta($user->ID, '_mumbai_delete_otp_expires');
            delete_user_meta($user->ID, '_mumbai_delete_otp_attempts');

            $delete_token = wp_generate_password(64, false, false);
            $delete_token_hash = hash('sha256', $delete_token);
            update_user_meta($user->ID, '_mumbai_delete_auth_token', $delete_token_hash);
            update_user_meta($user->ID, '_mumbai_delete_auth_expires', time() + 600);

            return [
                'success'      => true,
                'message'      => 'Account deletion code verified.',
                'delete_token' => $delete_token,
            ];
        } finally {
            if ($has_db_lock) {
                $wpdb->query($wpdb->prepare("SELECT RELEASE_LOCK(%s)", $lock_name));
            }
        }
    }

    if ($purpose === 'register') {
        $norm_email = strtolower(trim($phone));
        $transient_key = '_mumbai_reg_otp_' . md5($norm_email);
        $stored = get_transient($transient_key);

        if (!$stored || !is_array($stored) || empty($stored['hash'])) {
            return new WP_Error('expired_otp', 'Verification code has expired or was not requested.', ['status' => 400]);
        }
        if (!empty($stored['expires']) && time() > (int) $stored['expires']) {
            delete_transient($transient_key);
            return new WP_Error('expired_otp', 'Verification code has expired. Please request a new code.', ['status' => 400]);
        }
        if (($stored['attempts'] ?? 0) >= 5) {
            delete_transient($transient_key);
            return new WP_Error('too_many_attempts', 'Too many invalid attempts. Please request a new code.', ['status' => 429]);
        }
        if (!hash_equals((string) $stored['hash'], (string) $otp_hash)) {
            $stored['attempts'] = ($stored['attempts'] ?? 0) + 1;
            $remaining_ttl = !empty($stored['expires']) ? max(1, (int) $stored['expires'] - time()) : 300;
            set_transient($transient_key, $stored, $remaining_ttl);
            return new WP_Error('invalid_otp', 'Invalid verification code.', ['status' => 400]);
        }

        delete_transient($transient_key);
        $registration_token = bin2hex(random_bytes(32));
        set_transient('_mumbai_reg_grant_' . md5($norm_email), hash('sha256', $registration_token), 600);
        return [
            'success'  => true,
            'message'  => 'Email verified successfully.',
            'verified' => true,
            'registration_token' => $registration_token,
        ];
    }

    $user = null;
    if ($purpose === 'reset_password') {
        if (is_email($phone)) {
            $user = get_user_by('email', $phone);
        } else {
            $user = mumbai_get_user_by_phone($phone);
        }
        if (!$user || mumbai_is_privileged_account($user) || mumbai_is_google_only_account($user)) {
            return new WP_Error('invalid_otp', 'Invalid or expired OTP.', ['status' => 400]);
        }
    }

    global $wpdb;
    $has_db_lock = !empty($wpdb) && method_exists($wpdb, 'get_var');
    $lock_name = 'mumbai_reset_' . (int) $user->ID;
    if ($has_db_lock) {
        $got_lock = (int) $wpdb->get_var($wpdb->prepare("SELECT GET_LOCK(%s, 5)", $lock_name));
        if (!$got_lock) {
            return new WP_Error('lock_timeout', 'Verification in progress, please retry.', ['status' => 429]);
        }
    }

    try {
        if (function_exists('clean_user_cache')) {
            clean_user_cache($user->ID);
        }
        $current_cred_ver = mumbai_get_credential_version($user->ID);

        $stored_hash = get_user_meta($user->ID, '_mumbai_otp_hash', true);
        $expires = (int) get_user_meta($user->ID, '_mumbai_otp_expires', true);
        $attempts = (int) get_user_meta($user->ID, '_mumbai_otp_attempts', true);
        $stored_purpose = get_user_meta($user->ID, '_mumbai_otp_purpose', true);
        $stored_pending_phone = get_user_meta($user->ID, '_mumbai_otp_pending_phone', true);
        $otp_cred_ver = (int) get_user_meta($user->ID, '_mumbai_otp_cred_ver', true);

        if (!empty($stored_purpose) && $stored_purpose !== $purpose) {
            return new WP_Error('invalid_otp_purpose', 'This OTP was not issued for this action.', ['status' => 400]);
        }

        if (!empty($stored_pending_phone)) {
            $is_email_match = (is_email($stored_pending_phone) || is_email($phone));
            $phone_match = $is_email_match
                ? (strtolower(trim($stored_pending_phone)) === strtolower(trim($phone)))
                : (mumbai_normalize_phone($stored_pending_phone) === mumbai_normalize_phone($phone));
            if (!$phone_match) {
                return new WP_Error('invalid_otp_phone', 'This OTP was not requested for this identifier.', ['status' => 400]);
            }
        }

        if (!$stored_hash || time() > $expires || $otp_cred_ver !== $current_cred_ver) {
            return new WP_Error('expired_otp', 'OTP has expired.', ['status' => 400]);
        }

        if ($attempts >= 5) {
            delete_user_meta($user->ID, '_mumbai_otp_hash');
            delete_user_meta($user->ID, '_mumbai_otp_expires');
            delete_user_meta($user->ID, '_mumbai_otp_cred_ver');
            return new WP_Error('max_attempts', 'Too many failed attempts. Please request a new OTP.', ['status' => 429]);
        }

        if (!hash_equals($stored_hash, $otp_hash)) {
            update_user_meta($user->ID, '_mumbai_otp_attempts', $attempts + 1);
            return new WP_Error('invalid_otp', 'Invalid OTP.', ['status' => 400]);
        }

        // Success! Clear OTP state and bind reset_token to the current credential version.
        delete_user_meta($user->ID, '_mumbai_otp_hash');
        delete_user_meta($user->ID, '_mumbai_otp_expires');
        delete_user_meta($user->ID, '_mumbai_otp_attempts');
        delete_user_meta($user->ID, '_mumbai_otp_purpose');
        delete_user_meta($user->ID, '_mumbai_otp_pending_phone');
        delete_user_meta($user->ID, '_mumbai_otp_cred_ver');

        $reset_token = wp_generate_password(64, false, false);
        $reset_token_hash = hash('sha256', $reset_token);
        update_user_meta($user->ID, '_mumbai_reset_auth_token', $reset_token_hash);
        update_user_meta($user->ID, '_mumbai_reset_auth_expires', time() + 900);
        update_user_meta($user->ID, '_mumbai_reset_auth_cred_ver', $current_cred_ver);

        return [
            'success' => true,
            'message' => 'OTP verified. Proceed to reset password.',
            'reset_token' => $reset_token,
        ];
    } finally {
        if ($has_db_lock) {
            $wpdb->query($wpdb->prepare("SELECT RELEASE_LOCK(%s)", $lock_name));
        }
    }
}

function mumbai_otp_reset_password(WP_REST_Request $request) {
    $phone = sanitize_text_field($request->get_param('phone'));
    $reset_token = sanitize_text_field($request->get_param('reset_token'));
    $new_password = $request->get_param('new_password');

    if (!$phone || !$reset_token || !$new_password) {
        return new WP_Error('missing_params', 'Required parameters missing.', ['status' => 400]);
    }
    $pw_check = mumbai_validate_password($new_password);
    if ($pw_check !== true) {
        return new WP_Error('weak_password', $pw_check, ['status' => 400]);
    }

    if (is_email($phone)) {
        $user = get_user_by('email', $phone);
    } else {
        $user = mumbai_get_user_by_phone($phone);
    }
    if (!$user || mumbai_is_privileged_account($user) || mumbai_is_google_only_account($user)) {
        return new WP_Error('invalid_request', 'Invalid request.', ['status' => 400]);
    }

    global $wpdb;
    $has_db_lock = !empty($wpdb) && method_exists($wpdb, 'get_var');
    $lock_name = 'mumbai_reset_' . (int) $user->ID;
    if ($has_db_lock) {
        $got_lock = (int) $wpdb->get_var($wpdb->prepare("SELECT GET_LOCK(%s, 5)", $lock_name));
        if (!$got_lock) {
            return new WP_Error('lock_timeout', 'Password reset in progress, please retry.', ['status' => 429]);
        }
    }

    try {
        if (function_exists('clean_user_cache')) {
            clean_user_cache($user->ID);
        }
        $current_cred_ver = mumbai_get_credential_version($user->ID);

        $stored_hash = get_user_meta($user->ID, '_mumbai_reset_auth_token', true);
        $expires = (int) get_user_meta($user->ID, '_mumbai_reset_auth_expires', true);
        $token_cred_ver = (int) get_user_meta($user->ID, '_mumbai_reset_auth_cred_ver', true);
        $token_hash = hash('sha256', $reset_token);

        if (!$stored_hash || time() > $expires || $token_cred_ver !== $current_cred_ver || !hash_equals($stored_hash, $token_hash)) {
            return new WP_Error('invalid_token', 'Reset session expired or invalid. Please verify OTP again.', ['status' => 401]);
        }

        // Atomically save new password, clear all recovery proofs + bump credential
        // version, and revoke all active sessions under the shared per-user session lock
        // so an in-flight login cannot straddle the password reset.
        try {
            $session_version = mumbai_with_user_session_lock($user->ID, function () use ($user, $new_password) {
                reset_password($user, $new_password);
                update_user_meta($user->ID, '_mumbai_has_custom_password', true);
                mumbai_clear_all_password_recovery_credentials($user->ID);
                return mumbai_revoke_all_user_sessions_locked($user->ID);
            });
        } catch (\Throwable $e) {
            mumbai_log("OTP password reset session revocation failed for user {$user->ID}: " . $e->getMessage());
            return new WP_Error('session_revocation_failed', 'Password was updated, but active sessions could not be revoked. Please sign in again.', ['status' => 500]);
        }
        if (is_wp_error($session_version)) {
            return $session_version;
        }
        delete_user_meta($user->ID, '_mumbai_failed_logins');
        delete_user_meta($user->ID, '_mumbai_lockout_until');

        return [
            'success'         => true,
            'message'         => 'Password reset successfully.',
            'user_id'         => (int) $user->ID,
            'session_version' => $session_version,
        ];
    } finally {
        if ($has_db_lock) {
            $wpdb->query($wpdb->prepare("SELECT RELEASE_LOCK(%s)", $lock_name));
        }
    }
}

/** Durable, fail-closed claim for employee product creation. */
function mumbai_product_create_operation(WP_REST_Request $request) {
    global $wpdb;
    $params = $request->get_json_params();
    $operation = (string) ($params['operation'] ?? '');
    $fingerprint = (string) ($params['fingerprint'] ?? '');
    $action = (string) ($params['action'] ?? '');
    if (!preg_match('/^[a-f0-9]{64}$/', $operation) || !preg_match('/^[a-f0-9]{64}$/', $fingerprint) || !in_array($action, ['claim', 'finish'], true)) {
        return new WP_Error('invalid_product_operation', 'Invalid product operation.', ['status' => 400]);
    }
    $key = 'mumbai_product_op_' . $operation;
    if ($action === 'claim') {
        $wpdb->last_error = '';
        $claimed = add_option($key, ['fingerprint' => $fingerprint, 'state' => 'pending'], '', false);
        if ($claimed) return ['claimed' => true, 'state' => 'pending'];
    }
    $wpdb->last_error = '';
    $record = get_option($key, null);
    if ($wpdb->last_error !== '' || !is_array($record)) {
        return new WP_Error('product_operation_unavailable', 'Unable to verify product creation state.', ['status' => 503]);
    }
    if (!hash_equals((string) ($record['fingerprint'] ?? ''), $fingerprint)) {
        return new WP_Error('product_operation_mismatch', 'This operation belongs to different product data.', ['status' => 409]);
    }
    if ($action === 'finish') {
        $product_id = absint($params['product_id'] ?? 0);
        if (!$product_id || get_post_type($product_id) !== 'product') return new WP_Error('invalid_product', 'Product could not be verified.', ['status' => 400]);
        if (($record['state'] ?? '') === 'complete' && (int) ($record['product_id'] ?? 0) !== $product_id) return new WP_Error('product_operation_conflict', 'Product operation conflict.', ['status' => 409]);
        $record['state'] = 'complete';
        $record['product_id'] = $product_id;
        $wpdb->last_error = '';
        update_option($key, $record, false);
        if ($wpdb->last_error !== '') return new WP_Error('product_operation_unavailable', 'Unable to confirm product creation.', ['status' => 503]);
        $stored = $wpdb->get_var($wpdb->prepare("SELECT option_value FROM {$wpdb->options} WHERE option_name = %s", $key));
        $verified = maybe_unserialize($stored);
        if ($wpdb->last_error !== '' || !is_array($verified) || ($verified['state'] ?? '') !== 'complete' || (int) ($verified['product_id'] ?? 0) !== $product_id) {
            return new WP_Error('product_operation_unavailable', 'Unable to confirm product creation.', ['status' => 503]);
        }
    }
    return ['claimed' => false, 'state' => $record['state'] ?? 'pending', 'product_id' => (int) ($record['product_id'] ?? 0)];
}

/** Record a WooCommerce REST success before its response can be lost in transit. */
function mumbai_record_completed_product_response($response, $server, $request) {
    if (!($request instanceof WP_REST_Request) || $request->get_method() !== 'POST' || $request->get_route() !== '/wc/v3/products' || !($response instanceof WP_REST_Response) || $response->get_status() !== 201) return $response;
    $body = $response->get_data();
    $product_id = is_array($body) ? absint($body['id'] ?? 0) : 0;
    if (!$product_id || get_post_type($product_id) !== 'product') return $response;
    $operation = '';
    foreach ((array) $request->get_param('meta_data') as $entry) {
        if (is_array($entry) && ($entry['key'] ?? '') === '_mumbai_create_operation') {
            $operation = (string) ($entry['value'] ?? '');
            break;
        }
    }
    if (!preg_match('/^[a-f0-9]{64}$/', $operation)) return $response;
    global $wpdb;
    $ids = $wpdb->get_col($wpdb->prepare("SELECT post_id FROM {$wpdb->postmeta} WHERE meta_key = %s AND meta_value = %s LIMIT 2", '_mumbai_create_operation', $operation));
    if ($wpdb->last_error !== '' || !is_array($ids) || count($ids) !== 1 || (int) $ids[0] !== $product_id) return $response;
    $key = 'mumbai_product_op_' . $operation;
    $wpdb->last_error = '';
    $record = get_option($key, null);
    if ($wpdb->last_error !== '' || !is_array($record) || ($record['state'] ?? '') !== 'pending') return $response;
    $record['state'] = 'complete';
    $record['product_id'] = $product_id;
    update_option($key, $record, false);
    return $response;
}
add_filter('rest_post_dispatch', 'mumbai_record_completed_product_response', PHP_INT_MAX, 3);

/*
 * ─────────────────────────────────────────────
 * PRODUCT MEDIA LIFECYCLE & SAFE ORPHAN CLEANUP
 * ─────────────────────────────────────────────
 */

/**
 * Strict 6-point check to verify if a media ID is referenced anywhere in WordPress.
 * 
 * @param int $media_id
 * @return array|false Returns reference details if referenced, or false if unreferenced.
 */
function mumbai_is_media_referenced($media_id) {
    global $wpdb;
    $media_id = absint($media_id);
    if (!$media_id) {
        return false;
    }

    // 1. Featured image reference (_thumbnail_id) across all post types (products, variations, posts, pages)
    $thumbnail_ref = $wpdb->get_var($wpdb->prepare(
        "SELECT pm.post_id FROM {$wpdb->postmeta} pm
         INNER JOIN {$wpdb->posts} p ON pm.post_id = p.ID
         WHERE pm.meta_key = '_thumbnail_id' 
           AND pm.meta_value = %s
           AND p.post_status != 'trash'
         LIMIT 1",
        (string) $media_id
    ));
    if ($wpdb->last_error !== '') return ['referenced' => true, 'type' => 'reference_check_failed'];
    if (!empty($thumbnail_ref)) {
        return [
            'referenced' => true,
            'type'       => '_thumbnail_id',
            'post_id'    => (int) $thumbnail_ref,
        ];
    }

    // 2. Product gallery reference (_product_image_gallery) - comma-separated list of media IDs
    // Formats: '123' OR '123,...' OR '...,123,...' OR '...,123'
    $str_id = (string) $media_id;
    $gallery_ref = $wpdb->get_var($wpdb->prepare(
        "SELECT pm.post_id FROM {$wpdb->postmeta} pm
         INNER JOIN {$wpdb->posts} p ON pm.post_id = p.ID
         WHERE pm.meta_key = '_product_image_gallery'
           AND (pm.meta_value = %s 
                OR pm.meta_value LIKE %s 
                OR pm.meta_value LIKE %s 
                OR pm.meta_value LIKE %s)
           AND p.post_status != 'trash'
         LIMIT 1",
        $str_id,
        $str_id . ',%',
        '%,' . $str_id . ',%',
        '%,' . $str_id
    ));
    if ($wpdb->last_error !== '') return ['referenced' => true, 'type' => 'reference_check_failed'];
    if (!empty($gallery_ref)) {
        return [
            'referenced' => true,
            'type'       => '_product_image_gallery',
            'post_id'    => (int) $gallery_ref,
        ];
    }

    // 3. Category / Term thumbnail reference (WooCommerce category images stored in termmeta)
    $term_ref = $wpdb->get_var($wpdb->prepare(
        "SELECT term_id FROM {$wpdb->termmeta}
         WHERE meta_key = 'thumbnail_id'
           AND meta_value = %s
         LIMIT 1",
        $str_id
    ));
    if ($wpdb->last_error !== '') return ['referenced' => true, 'type' => 'reference_check_failed'];
    if (!empty($term_ref)) {
        return [
            'referenced' => true,
            'type'       => 'termmeta_thumbnail_id',
            'term_id'    => (int) $term_ref,
        ];
    }

    // 4. Homepage banners option check
    $wpdb->last_error = '';
    $banners = get_option('mumbai_homepage_banners', []);
    if ($wpdb->last_error !== '') return ['referenced' => true, 'type' => 'reference_check_failed'];
    if (is_array($banners)) {
        foreach ($banners as $b) {
            if (!is_array($b)) continue;
            $desktop_id = !empty($b['desktop_media_id']) ? absint($b['desktop_media_id']) : 0;
            $mobile_id = !empty($b['mobile_media_id']) ? absint($b['mobile_media_id']) : 0;
            $video_id = !empty($b['video_media_id']) ? absint($b['video_media_id']) : 0;
            if ($desktop_id === $media_id || $mobile_id === $media_id || $video_id === $media_id) {
                return [
                    'referenced' => true,
                    'type'       => 'homepage_banner',
                    'banner_id'  => $b['id'] ?? 'unknown',
                ];
            }
        }
    }

    // The mobile banner uses its own option and can remain hidden while its
    // poster and video are still needed for a later publish.
    $wpdb->last_error = '';
    $thin_banner = get_option('mumbai_mobile_thin_banner', []);
    if ($wpdb->last_error !== '') return ['referenced' => true, 'type' => 'reference_check_failed'];
    if (is_array($thin_banner)) {
        $poster_id = !empty($thin_banner['media_id']) ? absint($thin_banner['media_id']) : 0;
        $video_id = !empty($thin_banner['video_media_id']) ? absint($thin_banner['video_media_id']) : 0;
        if ($poster_id === $media_id || $video_id === $media_id) {
            return [
                'referenced' => true,
                'type' => 'mobile_thin_banner',
                'banner_id' => $thin_banner['id'] ?? 'thin-banner-1',
            ];
        }
    }

    // 5. Active parent post check (if attachment has post_parent > 0 and that parent post is not in trash)
    $parent_id = $wpdb->get_var($wpdb->prepare(
        "SELECT post_parent FROM {$wpdb->posts} WHERE ID = %d AND post_type = 'attachment'",
        $media_id
    ));
    if ($wpdb->last_error !== '') return ['referenced' => true, 'type' => 'reference_check_failed'];
    if (!empty($parent_id) && (int) $parent_id > 0) {
        $parent_status = $wpdb->get_var($wpdb->prepare(
            "SELECT post_status FROM {$wpdb->posts} WHERE ID = %d",
            $parent_id
        ));
        if ($wpdb->last_error !== '') return ['referenced' => true, 'type' => 'reference_check_failed'];
        if ($parent_status && $parent_status !== 'trash') {
            return [
                'referenced' => true,
                'type'       => 'post_parent',
                'parent_id'  => (int) $parent_id,
            ];
        }
    }

    // 6. Embedded in published post/page/product content
    $wpdb->last_error = '';
    $attachment_url = wp_get_attachment_url($media_id);
    if ($wpdb->last_error !== '') return ['referenced' => true, 'type' => 'reference_check_failed'];
    if (!empty($attachment_url)) {
        $filename = basename($attachment_url);
        if (!empty($filename)) {
            $content_ref = $wpdb->get_var($wpdb->prepare(
                "SELECT ID FROM {$wpdb->posts}
                 WHERE post_status = 'publish'
                   AND post_type IN ('product', 'post', 'page')
                   AND post_content LIKE %s
                 LIMIT 1",
                '%' . $wpdb->esc_like($filename) . '%'
            ));
            if ($wpdb->last_error !== '') return ['referenced' => true, 'type' => 'reference_check_failed'];
            if (!empty($content_ref)) {
                return [
                    'referenced' => true,
                    'type'       => 'post_content',
                    'post_id'    => (int) $content_ref,
                ];
            }
        }
    }

    return false;
}

/**
 * Direct Media Upload endpoint for Node.js backend.
 * Authenticated via X-Mumbai-Internal-Key.
 */
function mumbai_upload_media_attachment(WP_REST_Request $request) {
    require_once ABSPATH . 'wp-admin/includes/file.php';
    require_once ABSPATH . 'wp-admin/includes/media.php';
    require_once ABSPATH . 'wp-admin/includes/image.php';

    $uploader_id = absint($request->get_param('uploader_id'));
    $filename = sanitize_file_name($request->get_param('filename') ?: ('upload_' . time() . '.webp'));

    $files = $request->get_file_params();
    $file = !empty($files['file']) ? $files['file'] : (!empty($files['image']) ? $files['image'] : null);

    $attachment_id = 0;

    if ($file && !empty($file['tmp_name'])) {
        $attachment_id = media_handle_sideload($file, 0);
        if (is_wp_error($attachment_id)) {
            return new WP_Error('upload_failed', $attachment_id->get_error_message(), ['status' => 500]);
        }
    } else {
        $body = $request->get_body();
        if (empty($body)) {
            return new WP_Error('empty_file', 'No image content provided.', ['status' => 400]);
        }

        $upload = wp_upload_bits($filename, null, $body);
        if (!empty($upload['error'])) {
            return new WP_Error('upload_failed', $upload['error'], ['status' => 500]);
        }

        $file_path = $upload['file'];
        $file_type = wp_check_filetype($filename, null);

        $attachment = [
            'post_mime_type' => $file_type['type'] ?: 'image/webp',
            'post_title'     => preg_replace('/\.[^.]+$/', '', $filename),
            'post_content'   => '',
            'post_status'    => 'inherit',
        ];

        $attachment_id = wp_insert_attachment($attachment, $file_path);
        if (!$attachment_id || is_wp_error($attachment_id)) {
            return new WP_Error('attachment_creation_failed', 'Failed to insert attachment into database.', ['status' => 500]);
        }

        $attach_data = wp_generate_attachment_metadata($attachment_id, $file_path);
        wp_update_attachment_metadata($attachment_id, $attach_data);
    }

    update_post_meta($attachment_id, '_mumbai_upload_status', 'pending');
    update_post_meta($attachment_id, '_mumbai_upload_time', time());
    if ($uploader_id > 0) {
        update_post_meta($attachment_id, '_mumbai_uploader_id', $uploader_id);
    }

    $url = wp_get_attachment_url($attachment_id);

    return [
        'success'    => true,
        'id'         => $attachment_id,
        'url'        => $url,
        'source_url' => $url,
    ];
}

/**
 * Track a newly uploaded media attachment as pending.
 */
function mumbai_track_pending_media(WP_REST_Request $request) {
    $media_id = absint($request->get_param('media_id'));
    $uploader_id = absint($request->get_param('uploader_id'));

    if (!$media_id) {
        return new WP_Error('invalid_media_id', 'Valid media_id required.', ['status' => 400]);
    }

    $post = get_post($media_id);
    if (!$post || $post->post_type !== 'attachment') {
        return new WP_Error('media_not_found', 'Media attachment not found.', ['status' => 404]);
    }

    update_post_meta($media_id, '_mumbai_upload_status', 'pending');
    update_post_meta($media_id, '_mumbai_upload_time', time());
    if ($uploader_id > 0) {
        update_post_meta($media_id, '_mumbai_uploader_id', $uploader_id);
    }

    return [
        'success'   => true,
        'media_id'  => $media_id,
        'status'    => 'pending',
        'timestamp' => time(),
    ];
}

/**
 * Mark uploaded media as attached to a product or product category.
 */
function mumbai_mark_media_attached(WP_REST_Request $request) {
    global $wpdb;
    $media_ids = $request->get_param('media_ids');
    $product_id = absint($request->get_param('product_id'));
    $category_id = absint($request->get_param('category_id'));

    if (!is_array($media_ids) || empty($media_ids)) {
        return new WP_Error('invalid_media_ids', 'media_ids array required.', ['status' => 400]);
    }
    if (($product_id > 0) === ($category_id > 0)) {
        return new WP_Error('invalid_media_target', 'Specify exactly one valid product_id or category_id.', ['status' => 400]);
    }
    if ($product_id > 0 && get_post_type($product_id) !== 'product') {
        return new WP_Error('invalid_media_product', 'The product does not exist.', ['status' => 404]);
    }
    if ($category_id > 0 && !term_exists($category_id, 'product_cat')) {
        return new WP_Error('invalid_media_category', 'The product category does not exist.', ['status' => 404]);
    }

    $updated = [];
    foreach ($media_ids as $id) {
        $m_id = absint($id);
        if (!$m_id) continue;

        $post = get_post($m_id);
        if (!$post || $post->post_type !== 'attachment') continue;

        $write_meta = static function ($id, $key, $value) use ($wpdb) {
            $wpdb->last_error = '';
            $result = update_post_meta($id, $key, $value);
            if ($wpdb->last_error !== '') return false;
            if ($result !== false) return true;
            $actual = $wpdb->get_var($wpdb->prepare("SELECT meta_value FROM {$wpdb->postmeta} WHERE post_id = %d AND meta_key = %s LIMIT 1", $id, $key));
            return $wpdb->last_error === '' && $actual !== null && (string) $actual === (string) $value;
        };
        if (!$write_meta($m_id, '_mumbai_upload_status', 'attached')) return new WP_Error('media_update_failed', 'Unable to confirm media attachment.', ['status' => 500]);
        if ($product_id > 0) {
            if (!$write_meta($m_id, '_mumbai_attached_product_id', $product_id)) return new WP_Error('media_update_failed', 'Unable to confirm media attachment.', ['status' => 500]);
            if ((int) $post->post_parent === 0) {
                $updated_parent = wp_update_post([
                    'ID'          => $m_id,
                    'post_parent' => $product_id,
                ], true);
                if (is_wp_error($updated_parent) || !$updated_parent) return new WP_Error('media_update_failed', 'Unable to confirm media attachment.', ['status' => 500]);
            }
        } elseif ($category_id > 0) {
            if (!$write_meta($m_id, '_mumbai_attached_category_id', $category_id)) return new WP_Error('media_update_failed', 'Unable to confirm media attachment.', ['status' => 500]);
        }
        $updated[] = $m_id;
    }

    return [
        'success'     => true,
        'updated_ids' => $updated,
        'count'       => count($updated),
    ];
}

/**
 * Delete media if completely unreferenced and meets context security rules.
 */
function mumbai_delete_media_if_unreferenced(WP_REST_Request $request) {
    $media_ids = $request->get_param('media_ids');
    $context = sanitize_text_field($request->get_param('context') ?: 'unknown');
    $uploader_id = absint($request->get_param('uploader_id'));

    if (empty($media_ids)) {
        $single_id = absint($request->get_param('media_id'));
        if ($single_id > 0) {
            $media_ids = [$single_id];
        }
    }

    if (!is_array($media_ids) || empty($media_ids)) {
        return new WP_Error('invalid_media_ids', 'media_ids array or media_id required.', ['status' => 400]);
    }

    $results = [];

    foreach ($media_ids as $id) {
        $m_id = absint($id);
        if (!$m_id) continue;

        $post = get_post($m_id);
        if (!$post || $post->post_type !== 'attachment') {
            $results[] = [
                'media_id' => $m_id,
                'deleted'  => false,
                'reason'   => 'not_found',
            ];
            continue;
        }

        $status = get_post_meta($m_id, '_mumbai_upload_status', true);
        $assigned_uploader = (int) get_post_meta($m_id, '_mumbai_uploader_id', true);

        // Guard for pending_removal (employee removes uploaded image before submitting):
        if ($context === 'pending_removal') {
            if ($status !== 'pending') {
                $results[] = [
                    'media_id' => $m_id,
                    'deleted'  => false,
                    'reason'   => 'not_pending',
                    'message'  => 'Cannot remove media that is already attached or not in pending state.',
                ];
                continue;
            }

            if ($uploader_id > 0 && $assigned_uploader > 0 && $assigned_uploader !== $uploader_id) {
                $user = get_user_by('id', $uploader_id);
                $is_admin = $user && in_array('administrator', (array) $user->roles);
                if (!$is_admin) {
                    $results[] = [
                        'media_id' => $m_id,
                        'deleted'  => false,
                        'reason'   => 'ownership_mismatch',
                    ];
                    continue;
                }
            }
        }

        // Strict reference check across all 6 dimensions
        $ref_check = mumbai_is_media_referenced($m_id);
        if (!empty($ref_check) && !empty($ref_check['referenced'])) {
            $results[] = [
                'media_id'  => $m_id,
                'deleted'   => false,
                'reason'    => 'referenced',
                'reference' => $ref_check,
            ];
            continue;
        }

        // Force delete attachment file and database row
        $deleted = wp_delete_attachment($m_id, true);
        if ($deleted) {
            $results[] = [
                'media_id' => $m_id,
                'deleted'  => true,
                'context'  => $context,
            ];
        } else {
            $results[] = [
                'media_id' => $m_id,
                'deleted'  => false,
                'reason'   => 'delete_failed',
            ];
        }
    }

    return [
        'success' => true,
        'results' => $results,
    ];
}

/**
 * Scan and clean up pending uploads older than 24 hours (86400 seconds).
 */
function mumbai_cleanup_pending_orphans($request = null) {
    global $wpdb;

    $cutoff = time() - 86400;

    $orphans = $wpdb->get_results($wpdb->prepare(
        "SELECT p.ID, pm_time.meta_value as upload_time
         FROM {$wpdb->posts} p
         INNER JOIN {$wpdb->postmeta} pm_status ON p.ID = pm_status.post_id AND pm_status.meta_key = '_mumbai_upload_status'
         INNER JOIN {$wpdb->postmeta} pm_time ON p.ID = pm_time.post_id AND pm_time.meta_key = '_mumbai_upload_time'
         WHERE p.post_type = 'attachment'
           AND pm_status.meta_value = 'pending'
           AND CAST(pm_time.meta_value AS UNSIGNED) < %d
         LIMIT 50",
        $cutoff
    ));

    $deleted_ids = [];
    $reclassified_ids = [];

    if (!empty($orphans)) {
        foreach ($orphans as $orphan) {
            $media_id = (int) $orphan->ID;
            $ref_check = mumbai_is_media_referenced($media_id);
            if (!empty($ref_check) && ($ref_check['type'] ?? '') === 'reference_check_failed') {
                continue;
            } elseif (!empty($ref_check) && !empty($ref_check['referenced'])) {
                update_post_meta($media_id, '_mumbai_upload_status', 'attached');
                $reclassified_ids[] = $media_id;
            } else {
                $del = wp_delete_attachment($media_id, true);
                if ($del) {
                    $deleted_ids[] = $media_id;
                }
            }
        }
    }

    return [
        'success'          => true,
        'inspected_count'  => count($orphans),
        'deleted_count'    => count($deleted_ids),
        'deleted_ids'      => $deleted_ids,
        'reclassified_ids' => $reclassified_ids,
        'cutoff_timestamp' => $cutoff,
    ];
}

// Register daily WP-Cron for orphaned media cleanup
add_action('mumbai_daily_media_cleanup', 'mumbai_cleanup_pending_orphans');
if (!wp_next_scheduled('mumbai_daily_media_cleanup')) {
    wp_schedule_event(time() + 3600, 'daily', 'mumbai_daily_media_cleanup');
}

/**
 * Hardening: Ensure .htaccess in wp-content/uploads/ prevents direct execution of PHP scripts.
 */
function mumbai_secure_uploads_directory() {
    $upload_dir = wp_upload_dir();
    $basedir = !empty($upload_dir['basedir']) ? $upload_dir['basedir'] : null;
    if (!$basedir || !is_dir($basedir) || !is_writable($basedir)) {
        return;
    }

    $htaccess_file = rtrim($basedir, '/\\') . '/.htaccess';
    if (!file_exists($htaccess_file)) {
        $rules = "# Block direct script execution in WordPress uploads directory\n"
               . "<FilesMatch \"(?i)\\.(php|phtml|php3|php4|php5|php7|php8|phar|inc|cgi|pl)$\">\n"
               . "    <IfModule mod_authz_core.c>\n"
               . "        Require all denied\n"
               . "    </IfModule>\n"
               . "    <IfModule !mod_authz_core.c>\n"
               . "        Deny from all\n"
               . "    </IfModule>\n"
               . "</FilesMatch>\n";
        @file_put_contents($htaccess_file, $rules);
    }
}
add_action('admin_init', 'mumbai_secure_uploads_directory');
add_action('mumbai_daily_media_cleanup', 'mumbai_secure_uploads_directory');

/**
 * Ensures core product categories (Trending, Imported) exist in WooCommerce.
 */
function mumbai_ensure_core_categories() {
    if (!taxonomy_exists('product_cat')) {
        return rest_ensure_response(['success' => false, 'message' => 'product_cat taxonomy unavailable']);
    }
    $categories_to_ensure = [
        [
            'name'        => 'Trending',
            'slug'        => 'trending',
            'description' => 'Trending, popular, and top-rated products at Mumbai Collection.',
        ],
        [
            'name'        => 'Imported',
            'slug'        => 'imported',
            'description' => 'Exclusive imported novelties, specialty toys, and gadgets.',
        ],
    ];
    $results = [];
    foreach ($categories_to_ensure as $cat) {
        $existing = get_term_by('slug', $cat['slug'], 'product_cat');
        $term_id = null;
        if (!$existing) {
            $inserted = wp_insert_term($cat['name'], 'product_cat', [
                'slug'        => $cat['slug'],
                'description' => $cat['description'],
            ]);
            if (!is_wp_error($inserted)) {
                $term_id = (int)$inserted['term_id'];
                $results[$cat['slug']] = 'created';
            } else {
                $results[$cat['slug']] = $inserted->get_error_message();
            }
        } else {
            $term_id = (int)$existing->term_id;
            $results[$cat['slug']] = 'exists';
        }

        // If category has zero items, link up to 6 published genuine products to it
        if ($term_id) {
            $term_obj = get_term($term_id, 'product_cat');
            if ($term_obj && (int)$term_obj->count === 0) {
                $p_ids = get_posts([
                    'post_type'      => 'product',
                    'post_status'    => 'publish',
                    'posts_per_page' => 6,
                    'fields'         => 'ids',
                ]);
                foreach ($p_ids as $pid) {
                    $title = get_the_title($pid);
                    if (strpos($title, 'TEST-') === false && strpos($title, 'LOADTEST-') === false) {
                        wp_set_object_terms($pid, [$term_id], 'product_cat', true);
                    }
                }
            }
        }
    }
    return rest_ensure_response(['success' => true, 'results' => $results]);
}

/**
 * Purges seed test products (TEST-* and LOADTEST-*) created during development/benchmarking.
 */
function mumbai_purge_seed_test_products(WP_REST_Request $request = null) {
    global $wpdb;
    $post_ids = $wpdb->get_col("
        SELECT ID FROM {$wpdb->posts}
        WHERE post_type IN ('product', 'product_variation')
          AND (post_title LIKE 'TEST-%' OR post_title LIKE 'LOADTEST-%' OR post_name LIKE 'test-%')
        LIMIT 1000
    ");
    $deleted = 0;
    if (!empty($post_ids)) {
        foreach ($post_ids as $id) {
            wp_delete_post((int)$id, true);
            $deleted++;
        }
    }

    $term_ids = $wpdb->get_col("
        SELECT t.term_id FROM {$wpdb->terms} t
        INNER JOIN {$wpdb->term_taxonomy} tt ON t.term_id = tt.term_id
        WHERE tt.taxonomy = 'product_cat'
          AND (t.name LIKE 'TEST-%' OR t.slug LIKE 'test-%')
    ");
    $deleted_terms = 0;
    if (!empty($term_ids)) {
        foreach ($term_ids as $tid) {
            wp_delete_term((int)$tid, 'product_cat');
            $deleted_terms++;
        }
    }

    return rest_ensure_response([
        'success'       => true,
        'deleted_count' => $deleted,
        'deleted_terms' => $deleted_terms,
        'has_more'      => count($post_ids) === 1000,
        'message'       => "Purged {$deleted} test products and {$deleted_terms} test categories.",
    ]);
}

/*
 * ─────────────────────────────────────────────
 * INVENTORY SCALING: WOOCOMMERCE PRODUCT REST QUERY
 * ─────────────────────────────────────────────
 * Adds server-side support for:
 * 1. stock_status=lowstock (_manage_stock = yes AND _stock > 0 AND _stock <= 5)
 * 2. SKU search via _sku postmeta in WooCommerce REST API
 * 3. Live stock counts calculation
 */
// Extend only the registered WooCommerce v3 products collection GET schema.
// Do not register lowstock as a WooCommerce product stock status: it is a
// computed filter and must never be persisted by product setters or editors.
add_filter('rest_endpoints', 'mumbai_wc_v3_product_lowstock_collection_params', 100, 1);
function mumbai_wc_v3_product_lowstock_collection_params($endpoints) {
    $route = '/wc/v3/products';
    if (!isset($endpoints[$route]) || !is_array($endpoints[$route])) {
        return $endpoints;
    }

    foreach ($endpoints[$route] as &$handler) {
        if (!is_array($handler) || !isset($handler['args']['stock_status'])) {
            continue;
        }

        $methods = $handler['methods'] ?? '';
        $has_get = is_string($methods)
            ? (bool) preg_match('/(^|[,\s])GET([,\s]|$)/i', $methods)
            : (is_array($methods) && (isset($methods['GET']) || in_array('GET', $methods, true)));
        if (!$has_get) {
            continue;
        }

        $enum = $handler['args']['stock_status']['enum'] ?? null;
        if (is_array($enum) && !in_array('lowstock', $enum, true)) {
            $handler['args']['stock_status']['enum'][] = 'lowstock';
        }
    }
    unset($handler);

    return $endpoints;
}

add_filter('woocommerce_rest_product_object_query', 'mumbai_wc_rest_product_object_query', 20, 2);
function mumbai_wc_rest_product_object_query($args, $request) {
    if ($request->get_param('mumbai_catalog_only') === '1' && $request->get_method() === 'GET') {
        $args['tax_query'][] = [
            'taxonomy' => 'product_visibility',
            'field' => 'name',
            'terms' => ['exclude-from-catalog'],
            'operator' => 'NOT IN',
        ];
    }
    // 1. Server-side lowstock filter
    $stock_status = $request->get_param('stock_status');
    if ($stock_status === 'lowstock') {
        unset($args['stock_status']);

        // Clear stock_status on WP_REST_Request so WC_REST_Products_Controller
        // does not append '_stock_status = lowstock' to meta_query after this filter returns.
        if (is_object($request) && method_exists($request, 'set_param')) {
            $request->set_param('stock_status', null);
        }

        if (!isset($args['meta_query']) || !is_array($args['meta_query'])) {
            $args['meta_query'] = [];
        }

        $args['meta_query'][] = [
            'key'     => '_manage_stock',
            'value'   => 'yes',
            'compare' => '=',
        ];
        $args['meta_query'][] = [
            'key'     => '_stock_status',
            'value'   => 'instock',
            'compare' => '=',
        ];
        $args['meta_query'][] = [
            'key'     => '_stock',
            'value'   => 0,
            'type'    => 'NUMERIC',
            'compare' => '>',
        ];
        $args['meta_query'][] = [
            'key'     => '_stock',
            'value'   => 5,
            'type'    => 'NUMERIC',
            'compare' => '<=',
        ];
    }

    // 2. Pass search term to WP_Query for SKU matching
    $search = $request->get_param('search');
    if (!empty($search)) {
        $args['mumbai_sku_search'] = trim($search);
    }

    return $args;
}

/**
 * Strips invalid '_stock_status = lowstock' clause if added by WooCommerce core
 * and enforces low stock meta boundaries on the WP_Query.
 */
add_filter('posts_search', 'mumbai_extend_product_search_to_sku', 20, 2);
function mumbai_extend_product_search_to_sku($search_sql, $wp_query) {
    if (empty($search_sql)) {
        return $search_sql;
    }

    $sku_search = $wp_query->get('mumbai_sku_search');
    if (empty($sku_search)) {
        return $search_sql;
    }

    global $wpdb;
    $like = '%' . $wpdb->esc_like($sku_search) . '%';
    $sku_condition = $wpdb->prepare(
        "EXISTS (SELECT 1 FROM {$wpdb->postmeta} WHERE post_id = {$wpdb->posts}.ID AND meta_key = '_sku' AND meta_value LIKE %s)",
        $like
    );

    if (preg_match('/^(.*)\)\s*$/s', trim($search_sql), $matches)) {
        return $matches[1] . " OR ({$sku_condition})) ";
    }

    return $search_sql;
}

/**
 * Endpoint for live inventory stock counts using WooCommerce's `any` product
 * status scope (all editable statuses except statuses excluded from search).
 */
function mumbai_product_stock_count_query($sql, $values) {
    global $wpdb;

    $wpdb->last_error = '';
    $prepared = $wpdb->prepare($sql, ...$values);
    $result = $wpdb->get_var($prepared);
    if ($wpdb->last_error !== '' || $result === null || !is_numeric($result)) {
        return new WP_Error(
            'stock_counts_unavailable',
            'Product stock counts are temporarily unavailable.',
            ['status' => 500]
        );
    }

    return (int) $result;
}

function mumbai_get_product_stock_counts($request) {
    global $wpdb;

    // WP_Query's post_status="any" excludes exactly statuses whose registered
    // status has exclude_from_search=true. Match that collection scope here.
    $excluded_statuses = array_values(get_post_stati(['exclude_from_search' => true], 'names'));
    $status_clause = '';
    $status_values = [];
    if ($excluded_statuses) {
        $status_clause = ' AND p.post_status NOT IN (' . implode(',', array_fill(0, count($excluded_statuses), '%s')) . ')';
        $status_values = $excluded_statuses;
    }
    $base_values = array_merge(['product'], $status_values);
    $base_where = "p.post_type = %s{$status_clause}";

    $all = mumbai_product_stock_count_query(
        "SELECT COUNT(p.ID) FROM {$wpdb->posts} p WHERE {$base_where}",
        $base_values
    );
    if (is_wp_error($all)) return $all;

    $count_by_status = static function ($status) use ($wpdb, $base_where, $base_values) {
        return mumbai_product_stock_count_query(
            "SELECT COUNT(DISTINCT p.ID) FROM {$wpdb->posts} p
             INNER JOIN {$wpdb->postmeta} pm_status ON p.ID = pm_status.post_id AND pm_status.meta_key = '_stock_status' AND pm_status.meta_value = %s
             WHERE {$base_where}",
            array_merge([$status], $base_values)
        );
    };

    $instock = $count_by_status('instock');
    if (is_wp_error($instock)) return $instock;
    $onbackorder = $count_by_status('onbackorder');
    if (is_wp_error($onbackorder)) return $onbackorder;
    $outofstock = $count_by_status('outofstock');
    if (is_wp_error($outofstock)) return $outofstock;

    $lowstock = mumbai_product_stock_count_query(
        "SELECT COUNT(DISTINCT p.ID) FROM {$wpdb->posts} p
         INNER JOIN {$wpdb->postmeta} pm_status ON p.ID = pm_status.post_id AND pm_status.meta_key = '_stock_status' AND pm_status.meta_value = %s
         INNER JOIN {$wpdb->postmeta} pm_manage ON p.ID = pm_manage.post_id AND pm_manage.meta_key = '_manage_stock' AND pm_manage.meta_value = %s
         INNER JOIN {$wpdb->postmeta} pm_stock ON p.ID = pm_stock.post_id AND pm_stock.meta_key = '_stock'
         WHERE {$base_where}
           AND CAST(pm_stock.meta_value AS SIGNED) BETWEEN %d AND %d",
        array_merge(['instock', 'yes'], $base_values, [1, 5])
    );
    if (is_wp_error($lowstock)) return $lowstock;

    return rest_ensure_response([
        'success' => true,
        'counts'  => [
            'all'        => $all,
            'instock'    => $instock,
            'onbackorder' => $onbackorder,
            'lowstock'   => $lowstock,
            'outofstock' => $outofstock,
        ],
    ]);
}

/**
 * Fast compact product documents feed for search index ingestion.
 * Returns customer-visible, published products with their taxonomy terms and attributes.
 */
function mumbai_catalog_index_feed(WP_REST_Request $request) {
    global $wpdb;

    $page = max(1, absint($request->get_param('page') ?: 1));
    $per_page = min(5000, max(1, absint($request->get_param('per_page') ?: 2000)));
    $offset = ($page - 1) * $per_page;

    // Base query: published products excluding those hidden from search
    $visibility_subquery = "NOT EXISTS (
        SELECT 1 FROM {$wpdb->term_relationships} tr_vis
        INNER JOIN {$wpdb->term_taxonomy} tt_vis ON tt_vis.term_taxonomy_id = tr_vis.term_taxonomy_id
        INNER JOIN {$wpdb->terms} t_vis ON t_vis.term_id = tt_vis.term_id
        WHERE tr_vis.object_id = p.ID 
          AND tt_vis.taxonomy = 'product_visibility' 
          AND t_vis.name IN ('exclude-from-search')
    )";

    $total_raw = $wpdb->get_var("
        SELECT COUNT(*) FROM {$wpdb->posts} p 
        WHERE p.post_type = 'product' AND p.post_status = 'publish' AND {$visibility_subquery}
    ");

    if (!empty($wpdb->last_error)) {
        return new WP_Error(
            'db_query_error',
            'Database error counting catalog products: ' . $wpdb->last_error,
            ['status' => 500]
        );
    }
    $total = (int) $total_raw;

    $products_query = $wpdb->prepare("
        SELECT p.ID, p.post_title, p.post_excerpt, pm_sku.meta_value AS sku
        FROM {$wpdb->posts} p
        LEFT JOIN {$wpdb->postmeta} pm_sku ON pm_sku.post_id = p.ID AND pm_sku.meta_key = '_sku'
        WHERE p.post_type = 'product' 
          AND p.post_status = 'publish'
          AND {$visibility_subquery}
        ORDER BY p.ID ASC
        LIMIT %d OFFSET %d
    ", $per_page, $offset);

    $product_rows = $wpdb->get_results($products_query, ARRAY_A);
    if (!empty($wpdb->last_error)) {
        return new WP_Error(
            'db_query_error',
            'Database error fetching catalog products: ' . $wpdb->last_error,
            ['status' => 500]
        );
    }

    if (empty($product_rows)) {
        if ($total > 0 && $offset < $total) {
            return new WP_Error(
                'catalog_query_anomaly',
                'Database returned 0 products while total reported ' . $total,
                ['status' => 500]
            );
        }
        return rest_ensure_response([
            'success' => true,
            'products' => [],
            'total' => $total,
            'totalPages' => $total > 0 ? (int) ceil($total / $per_page) : 0,
            'page' => $page,
            'per_page' => $per_page,
        ]);
    }

    $product_ids = array_map('intval', wp_list_pluck($product_rows, 'ID'));
    $ids_in = implode(',', $product_ids);

    // Load product_cat taxonomy tree once per batch to walk and index all category ancestors
    $all_cats = $wpdb->get_results("
        SELECT tt.term_id, tt.parent, t.name
        FROM {$wpdb->term_taxonomy} tt
        INNER JOIN {$wpdb->terms} t ON t.term_id = tt.term_id
        WHERE tt.taxonomy = 'product_cat'
    ", ARRAY_A);

    if (!empty($wpdb->last_error)) {
        return new WP_Error(
            'db_query_error',
            'Database error fetching category taxonomy: ' . $wpdb->last_error,
            ['status' => 500]
        );
    }
    $cat_by_id = [];
    $parent_map = [];
    foreach ($all_cats as $c) {
        $tid = (int) $c['term_id'];
        $cat_by_id[$tid] = html_entity_decode($c['name'], ENT_QUOTES | ENT_HTML5, 'UTF-8');
        $parent_map[$tid] = (int) $c['parent'];
    }

    $get_ancestors = function ($term_id) use ($cat_by_id, $parent_map) {
        $ancestors = [];
        $curr = (int) $term_id;
        $visited = [];
        while (!empty($parent_map[$curr]) && !isset($visited[$curr])) {
            $visited[$curr] = true;
            $parent_id = $parent_map[$curr];
            if (!empty($cat_by_id[$parent_id])) {
                $ancestors[] = $cat_by_id[$parent_id];
            }
            $curr = $parent_id;
        }
        return $ancestors;
    };

    // Fetch categories (with term_id for ancestor lookup), tags and attributes
    $terms_rows = $wpdb->get_results("
        SELECT tr.object_id, tt.taxonomy, t.name, tt.term_id
        FROM {$wpdb->term_relationships} tr
        INNER JOIN {$wpdb->term_taxonomy} tt ON tt.term_taxonomy_id = tr.term_taxonomy_id
        INNER JOIN {$wpdb->terms} t ON t.term_id = tt.term_id
        WHERE tr.object_id IN ({$ids_in})
          AND (tt.taxonomy IN ('product_cat', 'product_tag') OR tt.taxonomy LIKE 'pa_%')
    ", ARRAY_A);

    if (!empty($wpdb->last_error)) {
        return new WP_Error(
            'db_query_error',
            'Database error fetching product terms: ' . $wpdb->last_error,
            ['status' => 500]
        );
    }

    $cat_map = [];
    $tag_map = [];
    $attr_map = [];
    foreach ($terms_rows as $row) {
        $pid = (int) $row['object_id'];
        $tax = $row['taxonomy'];
        $name = html_entity_decode($row['name'], ENT_QUOTES | ENT_HTML5, 'UTF-8');
        if ($tax === 'product_cat') {
            $cat_map[$pid][] = $name;
            // Append all ancestors up to root
            foreach ($get_ancestors($row['term_id']) as $anc) {
                $cat_map[$pid][] = $anc;
            }
        } elseif ($tax === 'product_tag') {
            $tag_map[$pid][] = $name;
        } elseif (str_starts_with($tax, 'pa_')) {
            $attr_map[$pid][] = $name;
        }
    }

    // Fetch custom attributes from _product_attributes
    $meta_rows = $wpdb->get_results("
        SELECT post_id, meta_value FROM {$wpdb->postmeta}
        WHERE post_id IN ({$ids_in}) AND meta_key = '_product_attributes' AND meta_value != ''
    ", ARRAY_A);

    if (!empty($wpdb->last_error)) {
        return new WP_Error(
            'db_query_error',
            'Database error fetching product attributes meta: ' . $wpdb->last_error,
            ['status' => 500]
        );
    }

    foreach ($meta_rows as $mrow) {
        $pid = (int) $mrow['post_id'];
        $attrs = maybe_unserialize($mrow['meta_value']);
        if (is_array($attrs)) {
            foreach ($attrs as $attr) {
                if (!empty($attr['name'])) {
                    $attr_map[$pid][] = html_entity_decode($attr['name'], ENT_QUOTES | ENT_HTML5, 'UTF-8');
                }
                if (!empty($attr['value'])) {
                    $values = explode('|', $attr['value']);
                    foreach ($values as $v) {
                        $v = trim($v);
                        if ($v !== '') {
                            $attr_map[$pid][] = html_entity_decode($v, ENT_QUOTES | ENT_HTML5, 'UTF-8');
                        }
                    }
                }
            }
        }
    }

    $documents = [];
    foreach ($product_rows as $p) {
        $pid = (int) $p['ID'];
        $cats = array_values(array_unique($cat_map[$pid] ?? []));
        $tags = array_values(array_unique($tag_map[$pid] ?? []));
        $attrs = array_values(array_unique($attr_map[$pid] ?? []));

        $documents[] = [
            'id' => $pid,
            'title' => html_entity_decode($p['post_title'], ENT_QUOTES | ENT_HTML5, 'UTF-8'),
            'sku' => (string) ($p['sku'] ?? ''),
            'categories' => $cats,
            'tags' => $tags,
            'attributes' => $attrs,
            'short_description' => wp_strip_all_tags($p['post_excerpt'] ?? ''),
        ];
    }

    return rest_ensure_response([
        'success' => true,
        'products' => $documents,
        'total' => $total,
        'totalPages' => $total > 0 ? (int) ceil($total / $per_page) : 0,
        'page' => $page,
        'per_page' => $per_page,
    ]);
}

/**
 * Database-ranked catalog search. Matching and pagination happen before the
 * Node gateway hydrates product cards, so relevant results are not lost by
 * paginating WooCommerce's broader description search first.
 */
function mumbai_catalog_search(WP_REST_Request $request) {
    global $wpdb;

    $query = trim(substr((string) $request->get_param('q'), 0, 80));
    $page = max(1, absint($request->get_param('page') ?: 1));
    $per_page = min(50, max(1, absint($request->get_param('per_page') ?: 20)));
    if (mb_strlen($query, 'UTF-8') < 2) {
        return rest_ensure_response([
            'success' => true,
            'ids' => [],
            'total' => 0,
            'totalPages' => 0,
            'page' => $page,
            'per_page' => $per_page,
        ]);
    }

    // Preserve Unicode letters and marks (e.g. Devanagari, Marathi)
    $normalized = mb_strtolower($query, 'UTF-8');
    // Normalize connector terms
    $normalized = preg_replace('/\b(?:usb\s+)?type\s*[-_]?\s*c\b/ui', 'typec', $normalized);
    $normalized = preg_replace('/\busb\s*[-_]?\s*c\b/ui', 'typec', $normalized);
    $normalized = preg_replace('/\bc\s*[-_]?\s*type\b/ui', 'typec', $normalized);
    $normalized = preg_replace('/[^\p{L}\p{M}\p{N}]+/u', ' ', $normalized);
    $normalized = trim(preg_replace('/\s+/u', ' ', $normalized));

    $stop_words = ['a', 'an', 'and', 'for', 'in', 'of', 'the', 'to', 'with'];
    $tokens = array_values(array_unique(array_filter(
        preg_split('/\s+/u', $normalized),
        static function ($token) use ($stop_words) {
            // Keep tokens with length > 1 OR numeric/age tokens (e.g. "3", "4", "5")
            return (mb_strlen($token, 'UTF-8') > 1 || preg_match('/\pN/u', $token)) && !in_array($token, $stop_words, true);
        }
    )));
    $tokens = array_slice($tokens, 0, 5);
    if (!$tokens) {
        return rest_ensure_response([
            'success' => true,
            'ids' => [],
            'total' => 0,
            'totalPages' => 0,
            'page' => $page,
            'per_page' => $per_page,
        ]);
    }

    $field_match = static function ($token) use ($wpdb) {
        $likes = [];
        if ($token === 'typec') {
            $likes = [
                '%' . $wpdb->esc_like('type-c') . '%',
                '%' . $wpdb->esc_like('type c') . '%',
                '%' . $wpdb->esc_like('usb-c') . '%',
                '%' . $wpdb->esc_like('usb c') . '%',
                '%' . $wpdb->esc_like('c-type') . '%',
                '%' . $wpdb->esc_like('typec') . '%',
            ];
        } else {
            $likes = ['%' . $wpdb->esc_like($token) . '%'];
        }

        $title_parts = [];
        $excerpt_parts = [];
        $content_parts = [];
        $sku_parts = [];
        $attr_parts = [];
        $cat_parts = [];

        foreach ($likes as $like) {
            $title_parts[] = $wpdb->prepare('LOWER(p.post_title) LIKE %s', $like);
            $excerpt_parts[] = $wpdb->prepare('LOWER(p.post_excerpt) LIKE %s', $like);
            $content_parts[] = $wpdb->prepare('LOWER(p.post_content) LIKE %s', $like);
            $sku_parts[] = $wpdb->prepare(
                "EXISTS (SELECT 1 FROM {$wpdb->postmeta} sku_pm WHERE sku_pm.post_id = p.ID AND sku_pm.meta_key = '_sku' AND LOWER(sku_pm.meta_value) LIKE %s)",
                $like
            );
            $attr_parts[] = $wpdb->prepare(
                "(EXISTS (SELECT 1 FROM {$wpdb->postmeta} attr_pm WHERE attr_pm.post_id = p.ID AND attr_pm.meta_key = '_product_attributes' AND LOWER(attr_pm.meta_value) LIKE %s)
                  OR EXISTS (SELECT 1 FROM {$wpdb->term_relationships} tr_pa 
                             INNER JOIN {$wpdb->term_taxonomy} tt_pa ON tt_pa.term_taxonomy_id = tr_pa.term_taxonomy_id AND tt_pa.taxonomy LIKE 'pa_%'
                             INNER JOIN {$wpdb->terms} t_pa ON t_pa.term_id = tt_pa.term_id 
                             WHERE tr_pa.object_id = p.ID AND LOWER(t_pa.name) LIKE %s))",
                $like,
                $like
            );
            $cat_parts[] = $wpdb->prepare(
                "EXISTS (SELECT 1 FROM {$wpdb->term_relationships} tr INNER JOIN {$wpdb->term_taxonomy} tt ON tt.term_taxonomy_id = tr.term_taxonomy_id AND tt.taxonomy = 'product_cat' INNER JOIN {$wpdb->terms} t ON t.term_id = tt.term_id WHERE tr.object_id = p.ID AND LOWER(t.name) LIKE %s)",
                $like
            );
        }

        $title = '(' . implode(' OR ', $title_parts) . ')';
        $excerpt = '(' . implode(' OR ', $excerpt_parts) . ')';
        $content = '(' . implode(' OR ', $content_parts) . ')';
        $sku = '(' . implode(' OR ', $sku_parts) . ')';
        $attributes = '(' . implode(' OR ', $attr_parts) . ')';
        $category = '(' . implode(' OR ', $cat_parts) . ')';

        return compact('title', 'sku', 'attributes', 'category', 'excerpt', 'content');
    };

    $coverage_parts = [];
    $primary_parts = [];
    $category_parts = [];
    $score_parts = [];
    foreach ($tokens as $token) {
        $match = $field_match($token);
        $any = "({$match['title']} OR {$match['sku']} OR {$match['attributes']} OR {$match['category']} OR {$match['excerpt']} OR {$match['content']})";
        $primary = "({$match['title']} OR {$match['sku']} OR {$match['attributes']})";
        $coverage_parts[] = "(CASE WHEN {$any} THEN 1 ELSE 0 END)";
        $primary_parts[] = "(CASE WHEN {$primary} THEN 1 ELSE 0 END)";
        $category_parts[] = "(CASE WHEN {$match['category']} THEN 1 ELSE 0 END)";
        $score_parts[] = "(CASE WHEN {$match['title']} THEN 240 ELSE 0 END)";
        $score_parts[] = "(CASE WHEN {$match['sku']} THEN 170 ELSE 0 END)";
        $score_parts[] = "(CASE WHEN {$match['attributes']} THEN 100 ELSE 0 END)";
        $score_parts[] = "(CASE WHEN {$match['category']} THEN 45 ELSE 0 END)";
        $score_parts[] = "(CASE WHEN {$match['excerpt']} THEN 20 ELSE 0 END)";
        $score_parts[] = "(CASE WHEN {$match['content']} THEN 5 ELSE 0 END)";
    }

    $phrase_clauses = [$wpdb->prepare('LOWER(p.post_title) LIKE %s', '%' . $wpdb->esc_like($normalized) . '%')];
    $prefix_clauses = [$wpdb->prepare('LOWER(p.post_title) LIKE %s', $wpdb->esc_like($normalized) . '%')];
    if (strpos($normalized, 'typec') !== false) {
        foreach (['type-c', 'type c', 'usb-c', 'c-type'] as $cvar) {
            $vnorm = str_replace('typec', $cvar, $normalized);
            $phrase_clauses[] = $wpdb->prepare('LOWER(p.post_title) LIKE %s', '%' . $wpdb->esc_like($vnorm) . '%');
            $prefix_clauses[] = $wpdb->prepare('LOWER(p.post_title) LIKE %s', $wpdb->esc_like($vnorm) . '%');
        }
    }
    $phrase_sql = '(' . implode(' OR ', $phrase_clauses) . ')';
    $prefix_sql = '(' . implode(' OR ', $prefix_clauses) . ')';
    $score_parts[] = "(CASE WHEN {$phrase_sql} THEN 1000 ELSE 0 END)";
    $score_parts[] = "(CASE WHEN {$prefix_sql} THEN 120 ELSE 0 END)";
    $accessory_like = '% with %' . $wpdb->esc_like($normalized) . '%';
    $score_parts[] = '(CASE WHEN ' . $wpdb->prepare('LOWER(p.post_title) LIKE %s', $accessory_like) . ' THEN -300 ELSE 0 END)';

    $coverage_sql = implode(' + ', $coverage_parts);
    $primary_sql = implode(' + ', $primary_parts);
    $category_sql = implode(' + ', $category_parts);
    $score_sql = implode(' + ', $score_parts);
    $minimum_coverage = count($tokens) === 1 ? 1 : (int) ceil(count($tokens) * 0.6);
    $match_guard = "({$coverage_sql}) >= {$minimum_coverage} AND (({$primary_sql}) > 0";
    if (count($tokens) === 1) {
        $match_guard .= " OR ({$category_sql}) > 0";
    }
    $match_guard .= ')';

    $visibility_guard = "AND NOT EXISTS (
        SELECT 1 FROM {$wpdb->term_relationships} tr_vis
        INNER JOIN {$wpdb->term_taxonomy} tt_vis ON tt_vis.term_taxonomy_id = tr_vis.term_taxonomy_id
        INNER JOIN {$wpdb->terms} t_vis ON t_vis.term_id = tt_vis.term_id
        WHERE tr_vis.object_id = p.ID 
          AND tt_vis.taxonomy = 'product_visibility' 
          AND t_vis.name IN ('exclude-from-search')
    )";

    $base_from = "FROM {$wpdb->posts} p WHERE p.post_type = 'product' AND p.post_status = 'publish' {$visibility_guard} AND {$match_guard}";
    $total = (int) $wpdb->get_var("SELECT COUNT(*) {$base_from}");
    $offset = ($page - 1) * $per_page;
    $rows = $wpdb->get_results(
        $wpdb->prepare(
            "SELECT p.ID, ({$score_sql}) AS relevance {$base_from} ORDER BY relevance DESC, p.post_date DESC, p.ID DESC LIMIT %d OFFSET %d",
            $per_page,
            $offset
        ),
        ARRAY_A
    );

    return rest_ensure_response([
        'success' => true,
        'ids' => array_map('intval', wp_list_pluck($rows ?: [], 'ID')),
        'total' => $total,
        'totalPages' => $total > 0 ? (int) ceil($total / $per_page) : 0,
        'page' => $page,
        'per_page' => $per_page,
    ]);
}

/** Return an exact rating aggregate without hydrating every review body. */
function mumbai_catalog_review_summary(WP_REST_Request $request) {
    global $wpdb;
    $product_id = absint($request->get_param('id'));
    if (!$product_id) {
        return new WP_Error('invalid_product', 'Invalid product ID.', ['status' => 400]);
    }

    $rows = $wpdb->get_results($wpdb->prepare(
        "SELECT CAST(cm.meta_value AS UNSIGNED) AS rating, COUNT(*) AS review_count
         FROM {$wpdb->comments} c
         INNER JOIN {$wpdb->commentmeta} cm ON cm.comment_id = c.comment_ID AND cm.meta_key = 'rating'
         WHERE c.comment_post_ID = %d
           AND c.comment_approved = '1'
           AND c.comment_type IN ('review', '')
           AND CAST(cm.meta_value AS UNSIGNED) BETWEEN 1 AND 5
         GROUP BY CAST(cm.meta_value AS UNSIGNED)",
        $product_id
    ), ARRAY_A);

    $distribution = [1 => 0, 2 => 0, 3 => 0, 4 => 0, 5 => 0];
    $total = 0;
    $score = 0;
    foreach ($rows ?: [] as $row) {
        $rating = max(1, min(5, (int) $row['rating']));
        $count = max(0, (int) $row['review_count']);
        $distribution[$rating] = $count;
        $total += $count;
        $score += $rating * $count;
    }

    return rest_ensure_response([
        'success' => true,
        'productId' => $product_id,
        'totalReviews' => $total,
        'averageRating' => $total > 0 ? round($score / $total, 1) : 0,
        'ratingDistribution' => $distribution,
    ]);
}

/** Find a customer's review by indexed product/email fields across all pages. */
function mumbai_catalog_review_exists(WP_REST_Request $request) {
    global $wpdb;
    $product_id = absint($request->get_param('id'));
    $email = strtolower(trim(sanitize_email($request->get_param('email'))));
    if (!$product_id || !$email) {
        return new WP_Error('invalid_review_lookup', 'Product ID and customer email are required.', ['status' => 400]);
    }

    $review_id = (int) $wpdb->get_var($wpdb->prepare(
        "SELECT comment_ID FROM {$wpdb->comments}
         WHERE comment_post_ID = %d
           AND LOWER(comment_author_email) = %s
           AND comment_type IN ('review', '')
           AND comment_approved != 'trash'
         ORDER BY comment_ID DESC
         LIMIT 1",
        $product_id,
        $email
    ));

    return rest_ensure_response([
        'success' => true,
        'exists' => $review_id > 0,
        'reviewId' => $review_id ?: null,
    ]);
}

/*
 * ─────────────────────────────────────────────
 * EMPLOYEE ACCESS MANAGEMENT (ADMIN INTERNAL)
 * ─────────────────────────────────────────────
 */

/**
 * Validates allowed roles for employee promotion (ONLY 'employee' is allowed)
 */
function mumbai_is_valid_employee_role($role) {
    return $role === 'employee';
}

function mumbai_with_employee_allowlist_lock(callable $callback) {
    global $wpdb;
    if ((int) $wpdb->get_var("SELECT GET_LOCK('mumbai_employee_allowlist', 5)") !== 1) {
        return new WP_Error('employee_allowlist_busy', 'Staff invitations are being updated. Please try again.', ['status' => 503]);
    }
    try {
        return $callback();
    } finally {
        $wpdb->get_var("SELECT RELEASE_LOCK('mumbai_employee_allowlist')");
    }
}

function mumbai_admin_remove_employee_invitation(WP_REST_Request $request) {
    $email = strtolower(trim(sanitize_email($request->get_param('email') ?? '')));
    if (!is_email($email)) {
        return new WP_Error('invalid_email', 'Please provide a valid email address.', ['status' => 400]);
    }
    return mumbai_with_employee_allowlist_lock(function () use ($email) {
        $allowlist = (array) get_option('_mumbai_employee_allowlist', []);
        if (!isset($allowlist[$email])) {
            return new WP_Error('employee_invitation_conflict', 'This invitation has changed. Refresh the staff list.', ['status' => 409]);
        }
        unset($allowlist[$email]);
        if (!update_option('_mumbai_employee_allowlist', $allowlist)) {
            return new WP_Error('employee_invitation_write_failed', 'Unable to remove the staff invitation.', ['status' => 503]);
        }
        return rest_ensure_response(['success' => true, 'message' => 'Staff invitation removed.']);
    });
}

// Read the current role and workflow state after acquiring the user's session lock.
function mumbai_require_employee_transition($user_id, array $allowed_statuses) {
    clean_user_cache($user_id);
    $user = get_userdata($user_id);
    if (!$user) {
        return new WP_Error('user_not_found', 'User not found.', ['status' => 404]);
    }
    $roles = (array) $user->roles;
    if (array_intersect(['administrator', 'shop_manager'], $roles)) {
        return new WP_Error('invalid_target', 'This account cannot be managed through employee access.', ['status' => 400]);
    }
    $status = in_array('employee', $roles, true)
        ? 'approved'
        : (string) get_user_meta($user_id, '_mumbai_employee_status', true);
    if (!in_array($status, $allowed_statuses, true)) {
        return new WP_Error('employee_status_conflict', 'Employee access has changed. Refresh the list before trying again.', ['status' => 409]);
    }
    return $user;
}

function mumbai_admin_archive_employee(WP_REST_Request $request) {
    $user_id = absint($request->get_param('user_id') ?? 0);
    $admin_id = absint($request->get_param('admin_id') ?? 0);
    if (!$user_id || $user_id === $admin_id) {
        return new WP_Error('invalid_target', 'Choose an inactive staff entry.', ['status' => 400]);
    }

    return mumbai_with_user_session_lock($user_id, function () use ($user_id, $admin_id) {
        $user = mumbai_require_employee_transition($user_id, ['deactivated', 'rejected', 'archived']);
        if (is_wp_error($user)) return $user;

        $status = get_user_meta($user_id, '_mumbai_employee_status', true);
        if ($status !== 'archived') {
            if (!update_user_meta($user_id, '_mumbai_employee_status', 'archived', $status)) {
                return new WP_Error('employee_archive_failed', 'Unable to remove the staff entry.', ['status' => 503]);
            }
            mumbai_log("Inactive staff entry archived for user {$user_id} by admin {$admin_id} (previous_status={$status})");
        }

        return rest_ensure_response(['success' => true, 'message' => 'Removed from staff list.']);
    });
}

/**
 * Get all employees, pending access requests, and allowlisted emails
 */
function mumbai_admin_get_employees(WP_REST_Request $request) {
    $search = sanitize_text_field($request->get_param('search') ?? '');
    $status_filter = sanitize_text_field($request->get_param('status') ?? '');
    $user_id_param = $request->get_param('user_id');

    // Direct single employee lookup by ID (immune to list query caps)
    if (!empty($user_id_param) && is_numeric($user_id_param)) {
        $single_user = get_user_by('id', (int)$user_id_param);
        if ($single_user) {
            $roles = (array) $single_user->roles;
            $status = (string) get_user_meta($single_user->ID, '_mumbai_employee_status', true);
            $is_employee_role = in_array('employee', $roles, true);
            if ($is_employee_role) {
                $status = 'approved';
            }
            if (!empty($status) || $is_employee_role) {
                return rest_ensure_response([
                    'success' => true,
                    'employees' => [[
                        'id' => $single_user->ID,
                        'email' => strtolower(trim($single_user->user_email)),
                        'name' => trim($single_user->display_name) ?: $single_user->user_login,
                        'roles' => $roles,
                        'role' => $is_employee_role ? 'employee' : 'customer',
                        'status' => $status,
                    ]],
                ]);
            }
        }
        return rest_ensure_response(['success' => true, 'employees' => []]);
    }

    $result_list = [];
    $processed_emails = [];

    // 1. Fetch users with employee role or with _mumbai_employee_status meta (uncapped list query)
    $employee_role_users = get_users([
        'role'   => 'employee',
        'number' => -1,
        'fields' => 'all',
    ]);

    $meta_users = get_users([
        'meta_key'     => '_mumbai_employee_status',
        'meta_compare' => 'EXISTS',
        'number'       => -1,
        'fields'       => 'all',
    ]);

    $users_by_id = [];
    foreach (array_merge($employee_role_users, $meta_users) as $u) {
        $users_by_id[$u->ID] = $u;
    }
    $users = array_values($users_by_id);

    foreach ($users as $u) {
        $roles = (array) $u->roles;
        $status = (string) get_user_meta($u->ID, '_mumbai_employee_status', true);
        $is_employee_role = in_array('employee', $roles, true);

        // If not having status meta and not having employee role, skip
        if (empty($status) && !$is_employee_role) {
            continue;
        }

        if ($is_employee_role) {
            $status = 'approved';
        }

        $email = strtolower(trim($u->user_email));
        $processed_emails[] = $email;
        if ($status === 'archived') {
            continue;
        }

        $name = trim($u->display_name);
        if (empty($name)) {
            $name = $u->user_login;
        }

        $assigned_role = $is_employee_role ? 'employee' : 'customer';

        $requested_at = get_user_meta($u->ID, '_mumbai_employee_requested_at', true);
        $approved_at = get_user_meta($u->ID, '_mumbai_employee_approved_at', true);
        $approved_by = get_user_meta($u->ID, '_mumbai_employee_approved_by', true);
        $rejected_at = get_user_meta($u->ID, '_mumbai_employee_rejected_at', true);
        $notes = (string) get_user_meta($u->ID, '_mumbai_employee_notes', true);

        $phone = mumbai_get_user_contact_phone($u->ID);

        $entry = [
            'id'             => $u->ID,
            'email'          => $email,
            'name'           => $name,
            'phone'          => $phone,
            'roles'          => $roles,
            'role'           => $assigned_role,
            'requested_role' => 'employee',
            'status'         => $status,
            'requested_at'   => $requested_at ? (is_numeric($requested_at) ? date('c', (int)$requested_at) : $requested_at) : ($u->user_registered ? date('c', strtotime($u->user_registered)) : null),
            'approved_at'    => $approved_at ? (is_numeric($approved_at) ? date('c', (int)$approved_at) : $approved_at) : null,
            'approved_by'    => $approved_by ? (int)$approved_by : null,
            'rejected_at'    => $rejected_at ? (is_numeric($rejected_at) ? date('c', (int)$rejected_at) : $rejected_at) : null,
            'notes'          => $notes,
            'is_registered'  => true,
            'is_google_only' => mumbai_is_google_only_account($u),
            'has_usable_password' => !mumbai_is_google_only_account($u),
            'user_registered'=> $u->user_registered ? date('c', strtotime($u->user_registered)) : null,
        ];

        $result_list[] = $entry;
    }

    // 2. Fetch pending allowlisted emails that haven't registered yet
    $allowlist = (array) get_option('_mumbai_employee_allowlist', []);
    foreach ($allowlist as $norm_email => $entry) {
        if (in_array($norm_email, $processed_emails, true)) {
            continue;
        }

        $result_list[] = [
            'id'             => 'allowlist-' . md5($norm_email),
            'email'          => $norm_email,
            'name'           => 'Candidate (Not Registered)',
            'phone'          => '',
            'roles'          => ['customer'],
            'role'           => 'customer',
            'requested_role' => 'employee',
            'status'         => 'allowlisted',
            'requested_at'   => isset($entry['requested_at']) ? date('c', (int)$entry['requested_at']) : date('c'),
            'approved_at'    => null,
            'approved_by'    => null,
            'rejected_at'    => null,
            'notes'          => $entry['notes'] ?? '',
            'is_registered'  => false,
            'user_registered'=> null,
        ];
    }

    // Filter by search query if supplied
    if (!empty($search)) {
        $q = strtolower(trim($search));
        $result_list = array_values(array_filter($result_list, function ($item) use ($q) {
            return str_contains(strtolower($item['email']), $q) ||
                   str_contains(strtolower($item['name']), $q) ||
                   str_contains(strtolower($item['phone']), $q);
        }));
    }

    // Filter by status if supplied
    if (!empty($status_filter) && $status_filter !== 'all') {
        $result_list = array_values(array_filter($result_list, function ($item) use ($status_filter) {
            return $item['status'] === $status_filter;
        }));
    }

    // Sort: pending & allowlisted first, then active/approved, then deactivated/rejected
    usort($result_list, function ($a, $b) {
        $priority = [
            'pending'     => 1,
            'allowlisted' => 2,
            'approved'    => 3,
            'deactivated' => 4,
            'rejected'    => 5,
        ];
        $pA = $priority[$a['status']] ?? 9;
        $pB = $priority[$b['status']] ?? 9;
        if ($pA !== $pB) {
            return $pA <=> $pB;
        }
        return strcmp($b['requested_at'] ?? '', $a['requested_at'] ?? '');
    });

    return rest_ensure_response([
        'success'   => true,
        'employees' => $result_list,
        'count'     => count($result_list),
    ]);
}

/**
 * Request employee access / Allowlist an email
 */
function mumbai_admin_request_employee_access(WP_REST_Request $request) {
    $email = sanitize_email($request->get_param('email') ?? '');
    $role = sanitize_text_field($request->get_param('role') ?? 'employee');
    $notes = sanitize_textarea_field($request->get_param('notes') ?? '');
    $admin_id = absint($request->get_param('admin_id') ?? 0);

    if (empty($email) || !is_email($email)) {
        return new WP_Error('invalid_email', 'Please provide a valid email address.', ['status' => 400]);
    }

    if (!mumbai_is_valid_employee_role($role)) {
        return new WP_Error('invalid_role', "Invalid role. Only 'employee' can be requested.", ['status' => 400]);
    }

    $norm_email = strtolower(trim($email));
    $user = get_user_by('email', $norm_email);

    if ($user) {
        return mumbai_with_user_session_lock($user->ID, function () use ($user, $notes, $admin_id) {
            $current = mumbai_require_employee_transition($user->ID, ['', 'pending', 'rejected', 'deactivated', 'archived']);
            if (is_wp_error($current)) return $current;
            if (mumbai_is_google_only_account($current)) {
                return new WP_Error('google_only_account', 'Staff access requires an email-and-password account.', ['status' => 400]);
            }
            update_user_meta($user->ID, '_mumbai_employee_status', 'pending');
            update_user_meta($user->ID, '_mumbai_employee_requested_at', time());
            update_user_meta($user->ID, '_mumbai_employee_requested_role', 'employee');
            update_user_meta($user->ID, '_mumbai_employee_notes', $notes);
            if ($admin_id) {
                update_user_meta($user->ID, '_mumbai_employee_added_by', $admin_id);
            }

            mumbai_log("Employee access requested for registered user {$user->ID}");

            return rest_ensure_response([
                'success'       => true,
                'message'       => 'User added to pending approval queue.',
                'is_registered' => true,
                'user_id'       => $user->ID,
            ]);
        });
    }

    // User not registered yet: save to allowlist option
    return mumbai_with_employee_allowlist_lock(function () use ($norm_email, $notes, $admin_id) {
        if (get_user_by('email', $norm_email)) {
            return new WP_Error('employee_invitation_conflict', 'This account just registered. Submit the request again to queue it for approval.', ['status' => 409]);
        }
        $allowlist = (array) get_option('_mumbai_employee_allowlist', []);
        $invitation = [
            'email'          => $norm_email,
            'requested_role' => 'employee',
            'notes'          => $notes,
            'requested_at'   => time(),
            'added_by'       => $admin_id,
        ];
        if (($allowlist[$norm_email] ?? null) !== $invitation) {
            $allowlist[$norm_email] = $invitation;
            if (!update_option('_mumbai_employee_allowlist', $allowlist)) {
                return new WP_Error('employee_invitation_write_failed', 'Unable to save the staff invitation.', ['status' => 503]);
            }
        }

        return rest_ensure_response([
            'success'       => true,
            'message'       => 'Email allowlisted. Once the user registers with this email, they will appear in the pending approvals list.',
            'is_registered' => false,
        ]);
    });
}

/**
 * Approve employee access
 */
function mumbai_admin_approve_employee(WP_REST_Request $request) {
    $user_id = absint($request->get_param('user_id') ?? 0);
    $role = sanitize_text_field($request->get_param('role') ?? 'employee');
    $approved_by = absint($request->get_param('approved_by') ?? 0);

    if (!$user_id) {
        return new WP_Error('invalid_user', 'Valid User ID is required.', ['status' => 400]);
    }

    if (!mumbai_is_valid_employee_role($role)) {
        return new WP_Error('invalid_role', "Invalid role. Only 'employee' can be assigned.", ['status' => 400]);
    }

    $user = get_user_by('id', $user_id);
    if (!$user) {
        return new WP_Error('user_not_found', 'User not found.', ['status' => 404]);
    }

    if (in_array('administrator', (array)$user->roles, true)) {
        return new WP_Error('invalid_target', 'Cannot modify administrator roles.', ['status' => 400]);
    }

    if (mumbai_is_google_only_account($user)) {
        return new WP_Error(
            'google_only_account',
            'Cannot approve a Google-only account for staff access. Staff members must sign in with an email-and-password account.',
            ['status' => 400]
        );
    }

    try {
        $session_version = mumbai_with_user_session_lock($user_id, function () use ($user_id, $approved_by) {
            $wp_user = mumbai_require_employee_transition($user_id, ['pending']);
            if (is_wp_error($wp_user)) return $wp_user;
            if (mumbai_is_google_only_account($wp_user)) {
                return new WP_Error('google_only_account', 'Staff access requires an email-and-password account.', ['status' => 400]);
            }
            $wp_user->set_role('employee');

            update_user_meta($user_id, '_mumbai_employee_status', 'approved');
            update_user_meta($user_id, '_mumbai_employee_role', 'employee');
            update_user_meta($user_id, '_mumbai_employee_approved_at', time());
            update_user_meta($user_id, '_mumbai_employee_approved_by', $approved_by);
            delete_user_meta($user_id, '_mumbai_employee_rejected_at');

            return mumbai_revoke_all_user_sessions_locked($user_id);
        });
    } catch (\Throwable $e) {
        mumbai_log("Employee approval session revocation failed for user {$user_id}: " . $e->getMessage());
        return new WP_Error('session_revocation_failed', 'Unable to revoke existing sessions cleanly during approval.', ['status' => 500]);
    }
    if (is_wp_error($session_version)) {
        return $session_version;
    }

    mumbai_log("Employee access approved for user {$user_id} as employee by admin {$approved_by} (session_version={$session_version})");

    return rest_ensure_response([
        'success'         => true,
        'message'         => "User approved with role 'employee'.",
        'role'            => 'employee',
        'status'          => 'approved',
        'user_id'         => $user_id,
        'session_version' => (int) $session_version,
    ]);
}

/**
 * Reject employee access request
 */
function mumbai_admin_reject_employee(WP_REST_Request $request) {
    $user_id = absint($request->get_param('user_id') ?? 0);
    $reason = sanitize_textarea_field($request->get_param('reason') ?? '');
    $rejected_by = absint($request->get_param('rejected_by') ?? 0);

    if (!$user_id) {
        return new WP_Error('invalid_user', 'Valid User ID is required.', ['status' => 400]);
    }

    $user = get_user_by('id', $user_id);
    if (!$user) {
        return new WP_Error('user_not_found', 'User not found.', ['status' => 404]);
    }

    if (in_array('administrator', (array)$user->roles, true)) {
        return new WP_Error('invalid_target', 'Cannot modify administrator accounts.', ['status' => 400]);
    }

    try {
        $session_version = mumbai_with_user_session_lock($user_id, function () use ($user_id, $rejected_by, $reason) {
            $wp_user = mumbai_require_employee_transition($user_id, ['pending']);
            if (is_wp_error($wp_user)) return $wp_user;
            update_user_meta($user_id, '_mumbai_employee_status', 'rejected');
            update_user_meta($user_id, '_mumbai_employee_rejected_at', time());
            update_user_meta($user_id, '_mumbai_employee_rejected_by', $rejected_by);
            if ($reason !== '') {
                update_user_meta($user_id, '_mumbai_employee_rejection_reason', $reason);
            } else {
                delete_user_meta($user_id, '_mumbai_employee_rejection_reason');
            }
            return mumbai_revoke_all_user_sessions_locked($user_id);
        });
    } catch (\Throwable $e) {
        mumbai_log("Employee rejection session revocation failed for user {$user_id}: " . $e->getMessage());
        return new WP_Error('session_revocation_failed', 'Unable to revoke active sessions during rejection.', ['status' => 500]);
    }

    if (is_wp_error($session_version)) {
        return $session_version;
    }

    mumbai_log("Employee access rejected for user {$user_id} by admin {$rejected_by}");

    return rest_ensure_response([
        'success'         => true,
        'message'         => 'Employee access request rejected.',
        'status'          => 'rejected',
        'user_id'         => $user_id,
        'session_version' => (int) $session_version,
    ]);
}

/**
 * Update employee status (active / deactivated)
 */
function mumbai_admin_update_employee_status(WP_REST_Request $request) {
    $user_id = absint($request->get_param('user_id') ?? 0);
    $status = sanitize_text_field($request->get_param('status') ?? '');
    $updated_by = absint($request->get_param('updated_by') ?? 0);

    if (!$user_id) {
        return new WP_Error('invalid_user', 'Valid User ID is required.', ['status' => 400]);
    }

    if (!in_array($status, ['active', 'deactivated'], true)) {
        return new WP_Error('invalid_status', "Status must be 'active' or 'deactivated'.", ['status' => 400]);
    }

    $user = get_user_by('id', $user_id);
    if (!$user) {
        return new WP_Error('user_not_found', 'User not found.', ['status' => 404]);
    }

    if (in_array('administrator', (array)$user->roles, true)) {
        return new WP_Error('invalid_target', 'Cannot modify administrator accounts.', ['status' => 400]);
    }

    if ($status === 'deactivated') {
        try {
            $session_version = mumbai_with_user_session_lock($user_id, function () use ($user_id, $updated_by) {
                $wp_user = mumbai_require_employee_transition($user_id, ['approved']);
                if (is_wp_error($wp_user)) return $wp_user;
                $wp_user->set_role('customer');
                update_user_meta($user_id, '_mumbai_employee_status', 'deactivated');
                update_user_meta($user_id, '_mumbai_employee_deactivated_at', time());
                update_user_meta($user_id, '_mumbai_employee_deactivated_by', $updated_by);

                return mumbai_revoke_all_user_sessions_locked($user_id);
            });
        } catch (\Throwable $e) {
            mumbai_log("Employee deactivation session revocation failed for user {$user_id}: " . $e->getMessage());
            return new WP_Error('session_revocation_failed', 'Unable to revoke active sessions during deactivation.', ['status' => 500]);
        }
        if (is_wp_error($session_version)) {
            return $session_version;
        }

        mumbai_log("Employee access deactivated for user {$user_id} by admin {$updated_by} (session_version={$session_version})");

        return rest_ensure_response([
            'success'         => true,
            'message'         => 'Employee access deactivated and sessions revoked.',
            'status'          => 'deactivated',
            'user_id'         => $user_id,
            'session_version' => (int) $session_version,
        ]);
    } else {
        if (mumbai_is_google_only_account($user)) {
            return new WP_Error(
                'google_only_account',
                'Cannot reactivate a Google-only account for staff access. Staff members must sign in with an email-and-password account.',
                ['status' => 400]
            );
        }

        try {
            $session_version = mumbai_with_user_session_lock($user_id, function () use ($user_id, $updated_by) {
                $wp_user = mumbai_require_employee_transition($user_id, ['deactivated', 'rejected']);
                if (is_wp_error($wp_user)) return $wp_user;
                if (mumbai_is_google_only_account($wp_user)) {
                    return new WP_Error('google_only_account', 'Staff access requires an email-and-password account.', ['status' => 400]);
                }
                $wp_user->set_role('employee');
                update_user_meta($user_id, '_mumbai_employee_status', 'approved');
                update_user_meta($user_id, '_mumbai_employee_role', 'employee');
                update_user_meta($user_id, '_mumbai_employee_reactivated_at', time());
                update_user_meta($user_id, '_mumbai_employee_reactivated_by', $updated_by);

                return mumbai_revoke_all_user_sessions_locked($user_id);
            });
        } catch (\Throwable $e) {
            mumbai_log("Employee reactivation session revocation failed for user {$user_id}: " . $e->getMessage());
            return new WP_Error('session_revocation_failed', 'Unable to revoke existing sessions during reactivation.', ['status' => 500]);
        }
        if (is_wp_error($session_version)) {
            return $session_version;
        }

        mumbai_log("Employee access reactivated for user {$user_id} as employee by admin {$updated_by} (session_version={$session_version})");

        return rest_ensure_response([
            'success'         => true,
            'message'         => "Employee access reactivated with role 'employee'.",
            'status'          => 'approved',
            'role'            => 'employee',
            'user_id'         => $user_id,
            'session_version' => (int) $session_version,
        ]);
    }
}

/**
 * Revoke all active sessions for a user
 */
function mumbai_admin_revoke_employee_sessions(WP_REST_Request $request) {
    $user_id = absint($request->get_param('user_id') ?? 0);

    if (!$user_id) {
        return new WP_Error('invalid_user', 'Valid User ID is required.', ['status' => 400]);
    }

    $user = get_user_by('id', $user_id);
    if (!$user) {
        return new WP_Error('user_not_found', 'User not found.', ['status' => 404]);
    }

    $session_version = mumbai_revoke_all_user_sessions($user_id);
    if (is_wp_error($session_version)) {
        return $session_version;
    }

    mumbai_log("All sessions revoked for user {$user_id} with version {$session_version}");

    return rest_ensure_response([
        'success'         => true,
        'message'         => 'All active sessions have been revoked for this user.',
        'user_id'         => $user_id,
        'session_version' => $session_version,
    ]);
}

/**
 * ─────────────────────────────────────────────
 * STORE OPERATING HOURS HANDLERS
 * ─────────────────────────────────────────────
 */

/**
 * Get store operating hours configuration from wp_options
 */
function mumbai_get_store_hours() {
    $hours = get_transient('mumbai_store_hours');
    if ($hours === false || $hours === null) {
        $hours = get_option('mumbai_store_hours', null);
    }
    $version = 1;
    if (is_array($hours) && isset($hours['version'])) {
        $version = absint($hours['version']);
    } else {
        $opt_ver = absint(get_option('mumbai_store_hours_version', 1));
        if ($opt_ver > 0) $version = $opt_ver;
        if (is_array($hours)) $hours['version'] = $version;
    }
    return rest_ensure_response([
        'success'     => true,
        'store_hours' => $hours,
        'version'     => $version,
        'wp_timezone' => wp_timezone_string(),
        'gmt_offset'  => (float) get_option('gmt_offset', 0),
    ]);
}

/**
 * Save store operating hours configuration to wp_options with optimistic locking
 */
function mumbai_save_store_hours(WP_REST_Request $request) {
    global $wpdb;
    $lock_name = 'mumbai_store_hours_save';
    $locked = $wpdb->get_var($wpdb->prepare("SELECT GET_LOCK(%s, 5)", $lock_name));
    if (!$locked) {
        return new WP_Error(
            'lock_timeout',
            'Another store hours update is currently in progress. Please retry.',
            ['status' => 503]
        );
    }

    try {
        $config = $request->get_param('store_hours');
        if (!is_array($config)) {
            return new WP_Error('invalid_config', 'store_hours must be an array/object.', ['status' => 400]);
        }

        $raw_expected = $request->get_param('expected_version');
        if ($raw_expected === null || $raw_expected === '') {
            if (isset($config['expected_version']) && $config['expected_version'] !== '') {
                $raw_expected = $config['expected_version'];
            } else if (isset($config['version']) && $config['version'] !== '') {
                $raw_expected = $config['version'];
            }
        }

        // Strictly require expected_version to be a positive integer (reject decimals, strings, negatives, 0)
        if ($raw_expected === null || $raw_expected === '' || !is_numeric($raw_expected) || (int) $raw_expected != $raw_expected || (int) $raw_expected <= 0) {
            return new WP_Error(
                'missing_version',
                'expected_version is required and must be a positive integer.',
                ['status' => 400]
            );
        }

        $expected_version = (int) $raw_expected;

        // Fetch current persisted option directly under lock
        $current = get_option('mumbai_store_hours', null);
        $current_version = 1;
        if (is_array($current) && isset($current['version'])) {
            $current_version = absint($current['version']);
        } else {
            $opt_ver = absint(get_option('mumbai_store_hours_version', 1));
            if ($opt_ver > 0) $current_version = $opt_ver;
        }

        if ($expected_version !== $current_version) {
            return new WP_Error(
                'store_hours_conflict',
                'Another administrator updated the store operating hours while you were editing.',
                [
                    'status'           => 409,
                    'current_version'  => $current_version,
                    'expected_version' => $expected_version,
                ]
            );
        }

        $new_version = $current_version + 1;
        $config['version'] = $new_version;
        unset($config['expected_version']);

        $purge_caches = function () {
            if (function_exists('wp_cache_delete')) {
                wp_cache_delete('mumbai_store_hours', 'options');
                wp_cache_delete('mumbai_store_hours_version', 'options');
            }
        };

        if ($wpdb->query('START TRANSACTION') === false) {
            return new WP_Error(
                'transaction_start_failed',
                'Failed to start database transaction for store hours persistence.',
                ['status' => 503]
            );
        }

        try {
            update_option('mumbai_store_hours', $config, false);
            update_option('mumbai_store_hours_version', $new_version, false);

            if ($wpdb->query('COMMIT') === false) {
                $wpdb->query('ROLLBACK');
                $purge_caches();
                return new WP_Error(
                    'transaction_commit_failed',
                    'Failed to commit store hours changes to WordPress database.',
                    ['status' => 500]
                );
            }
        } catch (Throwable $writeErr) {
            $wpdb->query('ROLLBACK');
            $purge_caches();
            throw $writeErr;
        }

        // Post-commit authoritative database row verification for BOTH main config and version option
        $purge_caches();
        $db_options = $wpdb->get_results($wpdb->prepare(
            "SELECT option_name, option_value FROM {$wpdb->options} WHERE option_name IN (%s, %s)",
            'mumbai_store_hours',
            'mumbai_store_hours_version'
        ), OBJECT_K);

        $db_hours_raw = $db_options['mumbai_store_hours']->option_value ?? null;
        $db_saved = maybe_unserialize($db_hours_raw);
        $db_ver_raw = $db_options['mumbai_store_hours_version']->option_value ?? null;
        $db_opt_version = absint($db_ver_raw);

        if (!is_array($db_saved) || (int) ($db_saved['version'] ?? 0) !== $new_version || $db_opt_version !== $new_version) {
            return new WP_Error(
                'version_verification_failed',
                'Committed store hours version does not match expected persistent state.',
                ['status' => 500]
            );
        }

        // Set transient with verified persistence; if transient fails to set, delete it so reads bypass to verified DB row
        $transient_set = set_transient('mumbai_store_hours', $config, DAY_IN_SECONDS);
        if (!$transient_set) {
            delete_transient('mumbai_store_hours');
        }

        return rest_ensure_response([
            'success'     => true,
            'message'     => 'Store hours updated successfully.',
            'store_hours' => $config,
            'version'     => $new_version,
        ]);
    } finally {
        $wpdb->query($wpdb->prepare("SELECT RELEASE_LOCK(%s)", $lock_name));
    }
}

/**
 * ─────────────────────────────────────────────
 * REGISTERED CUSTOMERS DIRECTORY (ADMIN)
 * ─────────────────────────────────────────────
 */

/** Name of the materialized per-customer order-metrics table. */
/** Shared read-only reporting source: one row per sale, net of recorded refunds. */
function mumbai_reporting_orders_source($with_gateway_refunds = false) {
    global $wpdb;
    $table = $wpdb->prefix . 'wc_orders';
    $refund_amount = 'COALESCE(refunds.amount, 0)';
    $refund_join = "LEFT JOIN (SELECT parent_order_id, SUM(ABS(total_amount)) AS amount FROM {$table}
        WHERE type = 'shop_order_refund' GROUP BY parent_order_id) refunds ON refunds.parent_order_id = sale.id";
    if ($with_gateway_refunds) {
        $refund_join = '';
        $refund_amount = "COALESCE((SELECT SUM(ABS(w.total_amount)) FROM {$table} w
            WHERE w.parent_order_id = sale.id AND w.type = 'shop_order_refund'), 0)";
    }
    if ($with_gateway_refunds && get_option('mumbai_sales_reporting_schema_v1')) {
        $gateway_refunds = $wpdb->prefix . 'mumbai_sales_refunds';
        // A WooCommerce refund may mirror the same Razorpay refund. Never add both totals.
        $refund_amount = "GREATEST({$refund_amount}, IF(sale.payment_method = 'razorpay',
            COALESCE((SELECT SUM(g.amount_paise) / 100 FROM {$gateway_refunds} g
                WHERE g.payment_id = sale.transaction_id), 0), 0))";
    }
    return "(SELECT sale.id, sale.type, sale.status, sale.customer_id, sale.billing_email,
        sale.date_created_gmt, sale.payment_method, sale.currency,
        GREATEST(0, sale.total_amount - {$refund_amount}) AS total_amount
        FROM {$table} sale
        {$refund_join}
        WHERE sale.type = 'shop_order')";
}

/** Refund item quantities/totals are negative; fold them into their original line once. */
function mumbai_reporting_itemmeta_source() {
    global $wpdb;
    $meta = $wpdb->prefix . 'woocommerce_order_itemmeta';
    $items = $wpdb->prefix . 'woocommerce_order_items';
    $orders = $wpdb->prefix . 'wc_orders';
    return "(SELECT original.meta_id, original.order_item_id, original.meta_key,
        CASE WHEN original.meta_key IN ('_qty', '_line_total')
          THEN CAST(GREATEST(0, CAST(original.meta_value AS DECIMAL(20,6)) - COALESCE(refunds.amount, 0)) AS CHAR)
          ELSE original.meta_value END AS meta_value
        FROM {$meta} original LEFT JOIN (
          SELECT CAST(reference.meta_value AS UNSIGNED) AS item_id, value.meta_key,
                 SUM(ABS(CAST(value.meta_value AS DECIMAL(20,6)))) AS amount
          FROM {$meta} reference JOIN {$meta} value ON value.order_item_id = reference.order_item_id
          JOIN {$items} item ON item.order_item_id = reference.order_item_id
          JOIN {$orders} refund ON refund.id = item.order_id AND refund.type = 'shop_order_refund'
          WHERE reference.meta_key = '_refunded_item_id' AND value.meta_key IN ('_qty', '_line_total')
          GROUP BY item_id, value.meta_key
        ) refunds ON refunds.item_id = original.order_item_id AND refunds.meta_key = original.meta_key)";
}

function mumbai_require_reporting_hpos() {
    return class_exists('Automattic\\WooCommerce\\Utilities\\OrderUtil') &&
        Automattic\WooCommerce\Utilities\OrderUtil::custom_orders_table_usage_is_enabled();
}

function mumbai_customer_metrics_table_name() {
    global $wpdb;
    return $wpdb->prefix . 'mumbai_customer_metrics';
}

function mumbai_customer_search_table_name() {
    global $wpdb;
    return $wpdb->prefix . 'mumbai_customer_search';
}

function mumbai_customer_search_phones_table_name() {
    global $wpdb;
    return $wpdb->prefix . 'mumbai_customer_search_phones';
}

/** Create the customer metrics table and begin a resumable historical backfill. */
function mumbai_customer_metrics_queue_table_name() {
    global $wpdb;
    return $wpdb->prefix . 'mumbai_customer_metrics_queue';
}
function mumbai_upgrade_customer_metrics_table() {
    global $wpdb;
    $table = mumbai_customer_metrics_table_name();
    $table_exists = $wpdb->get_var($wpdb->prepare('SHOW TABLES LIKE %s', $table)) === $table;
    if ((int) get_option('mumbai_customer_metrics_schema_version', 0) < 1 || !$table_exists) {
        require_once ABSPATH . 'wp-admin/includes/upgrade.php';
        $charset_collate = $wpdb->get_charset_collate();
        dbDelta("CREATE TABLE {$table} (
            customer_id BIGINT UNSIGNED NOT NULL,
            orders_count BIGINT UNSIGNED NOT NULL DEFAULT 0,
            lifetime_spent DECIMAL(26,8) NOT NULL DEFAULT 0,
            last_order_date_gmt DATETIME NULL,
            last_order_id BIGINT UNSIGNED NULL,
            updated_at DATETIME NOT NULL,
            PRIMARY KEY  (customer_id),
            KEY lifetime_spent (lifetime_spent),
            KEY orders_count (orders_count),
            KEY last_order_date_gmt (last_order_date_gmt)
        ) {$charset_collate};");
        update_option('mumbai_customer_metrics_schema_version', 1, false);
        if (!$table_exists) {
            delete_option('mumbai_customer_metrics_backfill_complete');
            delete_option('mumbai_customer_metrics_backfill_last_customer_id');
        }
    }

    $queue_table = mumbai_customer_metrics_queue_table_name();
    $queue_table_exists = $wpdb->get_var($wpdb->prepare('SHOW TABLES LIKE %s', $queue_table)) === $queue_table;
    if ((int) get_option('mumbai_customer_metrics_queue_schema_version', 0) < 2 || !$queue_table_exists) {
        require_once ABSPATH . 'wp-admin/includes/upgrade.php';
        $charset_collate = $wpdb->get_charset_collate();
        dbDelta("CREATE TABLE {$queue_table} (
            customer_id BIGINT UNSIGNED NOT NULL,
            status VARCHAR(20) NOT NULL DEFAULT 'pending',
            attempts INT UNSIGNED NOT NULL DEFAULT 0,
            available_at DATETIME NOT NULL,
            claimed_at DATETIME NULL,
            claimed_by VARCHAR(64) NULL,
            enqueued_at DATETIME NOT NULL,
            updated_at DATETIME NOT NULL,
            revision BIGINT UNSIGNED NOT NULL DEFAULT 1,
            last_error TEXT NULL,
            PRIMARY KEY (customer_id),
            KEY status_available (status, available_at),
            KEY claimed_at (claimed_at)
        ) {$charset_collate};");

        $has_rev = (int) $wpdb->get_var($wpdb->prepare(
            "SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = %s AND COLUMN_NAME = 'revision'",
            $queue_table
        )) > 0;

        if (!$has_rev) {
            $wpdb->query("ALTER TABLE {$queue_table} ADD COLUMN revision BIGINT UNSIGNED NOT NULL DEFAULT 1 AFTER updated_at");
            $has_rev = (int) $wpdb->get_var($wpdb->prepare(
                "SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = %s AND COLUMN_NAME = 'revision'",
                $queue_table
            )) > 0;
        }

        // Only commit version 2 once the revision column is verified to exist on disk
        if ($has_rev && !$wpdb->last_error) {
            update_option('mumbai_customer_metrics_queue_schema_version', 2, false);
        } else {
            error_log("[mumbai_upgrade_customer_metrics_table] Failed to verify 'revision' column on {$queue_table}; schema version not bumped.");
        }
    }

    $search_table = mumbai_customer_search_table_name();
    $search_table_exists = $wpdb->get_var($wpdb->prepare('SHOW TABLES LIKE %s', $search_table)) === $search_table;
    if ((int) get_option('mumbai_customer_search_schema_version', 0) < 1 || !$search_table_exists) {
        require_once ABSPATH . 'wp-admin/includes/upgrade.php';
        $charset_collate = $wpdb->get_charset_collate();
        dbDelta("CREATE TABLE {$search_table} (
            customer_id BIGINT UNSIGNED NOT NULL,
            display_name VARCHAR(191) NOT NULL DEFAULT '',
            email VARCHAR(191) NOT NULL DEFAULT '',
            username VARCHAR(60) NOT NULL DEFAULT '',
            phone_digits VARCHAR(32) NOT NULL DEFAULT '',
            location_key VARCHAR(32) NOT NULL DEFAULT 'unassigned',
            search_text TEXT NOT NULL,
            updated_at DATETIME NOT NULL,
            PRIMARY KEY  (customer_id),
            KEY display_name (display_name),
            KEY email (email),
            KEY username (username),
            KEY phone_digits (phone_digits),
            KEY location_key (location_key),
            FULLTEXT KEY search_text_fulltext (search_text)
        ) {$charset_collate};");
        update_option('mumbai_customer_search_schema_version', 1, false);
        if (!$search_table_exists) {
            delete_option('mumbai_customer_search_backfill_complete');
            delete_option('mumbai_customer_search_backfill_last_user_id');
        }
    }

    $phones_table = mumbai_customer_search_phones_table_name();
    $phones_table_exists = $wpdb->get_var($wpdb->prepare('SHOW TABLES LIKE %s', $phones_table)) === $phones_table;
    if ((int) get_option('mumbai_customer_search_phones_schema_version', 0) < 1 || !$phones_table_exists) {
        require_once ABSPATH . 'wp-admin/includes/upgrade.php';
        $charset_collate = $wpdb->get_charset_collate();
        dbDelta("CREATE TABLE {$phones_table} (
            customer_id BIGINT UNSIGNED NOT NULL,
            phone_digits VARCHAR(32) NOT NULL,
            PRIMARY KEY  (customer_id, phone_digits),
            KEY phone_digits (phone_digits),
            KEY customer_id (customer_id)
        ) {$charset_collate};");
        update_option('mumbai_customer_search_phones_schema_version', 1, false);
        if (!$phones_table_exists) {
            delete_option('mumbai_customer_search_backfill_complete');
            delete_option('mumbai_customer_search_backfill_last_user_id');
        }
    }

    if (!get_option('mumbai_customer_metrics_backfill_complete') && !wp_next_scheduled('mumbai_customer_metrics_backfill_batch')) {
        wp_schedule_single_event(time() + 10, 'mumbai_customer_metrics_backfill_batch');
    }
    // Rebuild existing search records with the same address used by the directory.
    if ((int) get_option('mumbai_customer_search_address_version', 0) < 1) {
        delete_option('mumbai_customer_search_backfill_complete');
        delete_option('mumbai_customer_search_backfill_last_user_id');
        update_option('mumbai_customer_search_address_version', 1, false);
    }
    if (!get_option('mumbai_customer_search_backfill_complete') && !wp_next_scheduled('mumbai_customer_search_backfill_batch')) {
        wp_schedule_single_event(time() + 10, 'mumbai_customer_search_backfill_batch');
    }
}
add_action('init', 'mumbai_upgrade_customer_metrics_table', 31);

function mumbai_get_customer_location_key($city, $postcode, $address) {
    $city = strtolower(trim((string) $city));
    $postcode = preg_replace('/\D/', '', (string) $postcode);
    $address = strtolower((string) $address);
    if (strpos($city, 'vasai') !== false) {
        if (strpos($city, 'east') !== false || strpos($city, '(e)') !== false) return 'vasai-east';
        if (strpos($city, 'west') !== false || strpos($city, '(w)') !== false) return 'vasai-west';
    }
    if (strpos($city, 'nalasopara') !== false || strpos($city, 'nallasopara') !== false || strpos($city, 'sopara') !== false) {
        if (strpos($city, 'east') !== false || strpos($city, '(e)') !== false) return 'nalasopara-east';
        if (strpos($city, 'west') !== false || strpos($city, '(w)') !== false) return 'nalasopara-west';
    }
    $postcode_locations = [
        '401201' => 'vasai-west', '401202' => 'vasai-east', '401208' => 'vasai-east',
        '401203' => 'nalasopara-west', '401209' => 'nalasopara-east',
    ];
    if (isset($postcode_locations[$postcode])) return $postcode_locations[$postcode];
    $rules = [
        'vasai-east' => ['evershine', 'navghar'],
        'vasai-west' => ['chulna', 'babola', 'ambadi', 'vasai station west', 'vasai (w)', 'vasai west'],
        'nalasopara-east' => ['achole', 'moregaon', 'central park nalasopara', 'nalasopara (e)', 'nallasopara (e)', 'nalasopara east', 'nallasopara east'],
        'nalasopara-west' => ['patankar park', 'sopara west', 'nalasopara (w)', 'nallasopara (w)', 'nalasopara west', 'nallasopara west'],
    ];
    foreach ($rules as $key => $keywords) {
        foreach ($keywords as $keyword) {
            if (strpos($address, $keyword) !== false) return $key;
        }
    }
    return 'unassigned';
}

function mumbai_get_customer_directory_address($user_id) {
    $saved_addresses = get_user_meta($user_id, '_mumbai_saved_addresses', true);
    $saved_address = null;
    if (is_array($saved_addresses)) {
        foreach ($saved_addresses as $candidate) {
            if (!is_array($candidate) || trim((string) ($candidate['address_line1'] ?? '')) === '') continue;
            if ($saved_address === null) $saved_address = $candidate;
            if (strtolower((string) ($candidate['type'] ?? '')) === 'home') {
                $saved_address = $candidate;
                break;
            }
        }
    }
    if ($saved_address !== null) {
        $addr1 = trim((string) ($saved_address['address_line1'] ?? ''));
        $addr2 = trim((string) ($saved_address['address_line2'] ?? ''));
        $city = trim((string) ($saved_address['city'] ?? ''));
        $state = trim((string) ($saved_address['state'] ?? ''));
        $postcode = trim((string) ($saved_address['pincode'] ?? ''));
    } else {
        $addr1 = (string) get_user_meta($user_id, 'billing_address_1', true);
        $addr2 = (string) get_user_meta($user_id, 'billing_address_2', true);
        $city = trim((string) get_user_meta($user_id, 'billing_city', true));
        $state = trim((string) get_user_meta($user_id, 'billing_state', true));
        $postcode = (string) get_user_meta($user_id, 'billing_postcode', true);
    }
    return [$addr1, $addr2, $city, $state, $postcode];
}

/** Keep searchable, indexed records per customer instead of scanning many usermeta rows. */
function mumbai_sync_customer_search_index($user_id) {
    global $wpdb;
    $user_id = absint($user_id);
    $user = $user_id ? get_userdata($user_id) : false;
    $table = mumbai_customer_search_table_name();
    $phones_table = mumbai_customer_search_phones_table_name();
    if (!$user) {
        if ($user_id) {
            $tx_start = $wpdb->query('START TRANSACTION');
            if ($tx_start === false || !empty($wpdb->last_error)) {
                return false;
            }
            $d1 = $wpdb->delete($table, ['customer_id' => $user_id], ['%d']);
            $d2 = $wpdb->delete($phones_table, ['customer_id' => $user_id], ['%d']);
            if ($d1 === false || $d2 === false || !empty($wpdb->last_error)) {
                $wpdb->query('ROLLBACK');
                return false;
            }
            $tx_commit = $wpdb->query('COMMIT');
            if ($tx_commit === false || !empty($wpdb->last_error)) {
                $wpdb->query('ROLLBACK');
                return false;
            }
        }
        return true;
    }

    $first = (string) get_user_meta($user_id, 'first_name', true);
    $last = (string) get_user_meta($user_id, 'last_name', true);
    $all_phones = mumbai_get_user_all_contact_phones($user_id);
    $phone = !empty($all_phones) ? $all_phones[0] : mumbai_get_user_contact_phone($user_id);
    $address_parts = mumbai_get_customer_directory_address($user_id);
    [, , $city, , $postcode] = $address_parts;
    $address = implode(' ', array_filter($address_parts));
    $display_name = trim($first . ' ' . $last) ?: (string) $user->display_name;
    $phone_digits = preg_replace('/\D/', '', $phone);
    $search_text = strtolower(implode(' ', array_filter([
        $display_name, $user->user_email, $user->user_login, implode(' ', $all_phones), $address,
    ])));

    $tx_start = $wpdb->query('START TRANSACTION');
    if ($tx_start === false || !empty($wpdb->last_error)) {
        return false;
    }

    $res = $wpdb->replace($table, [
        'customer_id' => $user_id,
        'display_name' => $display_name,
        'email' => strtolower((string) $user->user_email),
        'username' => strtolower((string) $user->user_login),
        'phone_digits' => $phone_digits,
        'location_key' => mumbai_get_customer_location_key($city, $postcode, $address),
        'search_text' => $search_text,
        'updated_at' => current_time('mysql', true),
    ], ['%d', '%s', '%s', '%s', '%s', '%s', '%s', '%s']);

    if ($res === false || !empty($wpdb->last_error)) {
        $wpdb->query('ROLLBACK');
        return false;
    }

    // Sync all normalized contact phones into mumbai_customer_search_phones atomically
    $del_res = $wpdb->delete($phones_table, ['customer_id' => $user_id], ['%d']);
    if ($del_res === false || !empty($wpdb->last_error)) {
        $wpdb->query('ROLLBACK');
        return false;
    }

    foreach ($all_phones as $p_digit) {
        $p_res = $wpdb->replace($phones_table, [
            'customer_id' => $user_id,
            'phone_digits' => $p_digit,
        ], ['%d', '%s']);
        if ($p_res === false || !empty($wpdb->last_error)) {
            $wpdb->query('ROLLBACK');
            return false;
        }
    }

    $tx_commit = $wpdb->query('COMMIT');
    if ($tx_commit === false || !empty($wpdb->last_error)) {
        $wpdb->query('ROLLBACK');
        return false;
    }
    return true;
}

function mumbai_schedule_customer_search_index_update($user_id, $meta_id = null, $meta_key = null) {
    if ($meta_key !== null && !in_array($meta_key, [
        'first_name', 'last_name', 'billing_phone', '_mumbai_user_profile', '_mumbai_saved_addresses',
        'billing_city', 'billing_state', 'billing_postcode', 'billing_address_1', 'billing_address_2',
    ], true)) {
        return;
    }
    wp_schedule_single_event(time() + 5, 'mumbai_sync_customer_search_index_event', [absint($user_id)]);
}
function mumbai_schedule_customer_search_index_from_meta($meta_id, $user_id, $meta_key) {
    mumbai_schedule_customer_search_index_update($user_id, $meta_id, $meta_key);
}
add_action('user_register', 'mumbai_schedule_customer_search_index_update', 10, 1);
add_action('profile_update', 'mumbai_schedule_customer_search_index_update', 10, 1);
add_action('added_user_meta', 'mumbai_schedule_customer_search_index_from_meta', 10, 3);
add_action('updated_user_meta', 'mumbai_schedule_customer_search_index_from_meta', 10, 3);
add_action('deleted_user_meta', 'mumbai_schedule_customer_search_index_from_meta', 10, 3);

function mumbai_handle_sync_customer_search_index_event($user_id, $attempts = 0) {
    $user_id = absint($user_id);
    if (!$user_id) return;

    $success = mumbai_sync_customer_search_index($user_id);
    if (!$success) {
        $attempts = absint($attempts);
        if ($attempts < 5) {
            $next_attempts = $attempts + 1;
            // Check whether an equivalent retry is already scheduled before registering
            if (!wp_next_scheduled('mumbai_sync_customer_search_index_event', [$user_id, $next_attempts]) &&
                !wp_next_scheduled('mumbai_sync_customer_search_index_event', [$user_id])) {
                $delay = max(10, 15 * $next_attempts);
                $scheduled = wp_schedule_single_event(time() + $delay, 'mumbai_sync_customer_search_index_event', [$user_id, $next_attempts]);
                if (!$scheduled) {
                    error_log("[mumbai_sync_customer_search_index_event] Failed to schedule retry attempt {$next_attempts} for customer {$user_id}.");
                }
            }
        } else {
            error_log("[mumbai_sync_customer_search_index_event] Customer search index sync failed after {$attempts} attempts for user ID {$user_id}.");
        }
    }
}
add_action('mumbai_sync_customer_search_index_event', 'mumbai_handle_sync_customer_search_index_event', 10, 2);
add_action('deleted_user', function ($user_id) {
    global $wpdb;
    $wpdb->delete(mumbai_customer_search_table_name(), ['customer_id' => absint($user_id)], ['%d']);
    $wpdb->delete(mumbai_customer_search_phones_table_name(), ['customer_id' => absint($user_id)], ['%d']);
}, 10, 1);

function mumbai_customer_search_backfill_batch() {
    global $wpdb;
    $batch_size = 250;
    $last_id = (int) get_option('mumbai_customer_search_backfill_last_user_id', 0);
    $user_ids = $wpdb->get_col($wpdb->prepare(
        "SELECT ID FROM {$wpdb->users} WHERE ID > %d ORDER BY ID ASC LIMIT %d",
        $last_id,
        $batch_size
    ));
    if (!empty($wpdb->last_error)) {
        wp_schedule_single_event(time() + 30, 'mumbai_customer_search_backfill_batch');
        return;
    }
    if (empty($user_ids)) {
        update_option('mumbai_customer_search_backfill_complete', 1, false);
        delete_option('mumbai_customer_search_backfill_last_user_id');
        return;
    }
    $user_ids = array_map('absint', $user_ids);
    update_meta_cache('user', $user_ids);
    $write_failed = false;
    $last_successful_id = $last_id;
    foreach ($user_ids as $user_id) {
        if (mumbai_sync_customer_search_index($user_id) === false) {
            $write_failed = true;
            break;
        }
        $last_successful_id = $user_id;
    }
    if ($write_failed) {
        if ($last_successful_id > $last_id) {
            update_option('mumbai_customer_search_backfill_last_user_id', $last_successful_id, false);
        }
        wp_schedule_single_event(time() + 30, 'mumbai_customer_search_backfill_batch');
        return;
    }
    update_option('mumbai_customer_search_backfill_last_user_id', max($user_ids), false);
    wp_schedule_single_event(time() + 15, 'mumbai_customer_search_backfill_batch');
}
add_action('mumbai_customer_search_backfill_batch', 'mumbai_customer_search_backfill_batch');

/** Recalculate exactly one customer's metrics after one of their orders changes. */
function mumbai_refresh_customer_metrics($customer_id) {
    global $wpdb;
    $customer_id = absint($customer_id);
    if (!$customer_id) return false;

    $reporting_source = mumbai_reporting_orders_source();
    if (!mumbai_require_reporting_hpos()) {
        mumbai_queue_customer_metrics_retry($customer_id, 'HPOS reporting required');
        return false;
    }

    $table_orders = $wpdb->prefix . 'wc_orders';
    $table_metrics = mumbai_customer_metrics_table_name();
    $orders_exist = $wpdb->get_var($wpdb->prepare('SHOW TABLES LIKE %s', $table_orders)) === $table_orders;
    $metrics_exist = $wpdb->get_var($wpdb->prepare('SHOW TABLES LIKE %s', $table_metrics)) === $table_metrics;

    // A database outage or missing table must enqueue a retry rather than silently dropping work
    if (!$orders_exist || !$metrics_exist || $wpdb->last_error) {
        $err = $wpdb->last_error ?: 'Metrics or orders table missing/unavailable';
        error_log("[mumbai_refresh_customer_metrics] DB error checking tables for customer {$customer_id}: " . $err);
        mumbai_queue_customer_metrics_retry($customer_id, $err);
        return false;
    }

    // Serialize calculation and write per customer to prevent out-of-order writes from stale calculations
    $lock_key = hash('sha256', 'mumbai_customer_metrics:' . $customer_id);
    $got_lock = (int) $wpdb->get_var($wpdb->prepare("SELECT GET_LOCK(%s, 10)", $lock_key)) === 1;
    if (!$got_lock) {
        error_log("[mumbai_refresh_customer_metrics] Metrics lock busy for customer {$customer_id}; queueing retry.");
        mumbai_queue_customer_metrics_retry($customer_id, 'Metrics lock busy');
        return false;
    }

    try {
        $invalid_statuses_sql = "('wc-pending', 'wc-cancelled', 'wc-failed', 'wc-refunded', 'wc-trash', 'wc-on-hold', 'wc-checkout-draft', 'pending', 'cancelled', 'failed', 'refunded', 'trash', 'on-hold', 'checkout-draft')";
        $row = $wpdb->get_row($wpdb->prepare(
            "SELECT COUNT(id) AS orders_count,
                    COALESCE(SUM(total_amount), 0) AS lifetime_spent,
                    MAX(date_created_gmt) AS last_order_date_gmt,
                    MAX(id) AS last_order_id
             FROM {$reporting_source} reporting_orders
             WHERE customer_id = %d AND status NOT IN {$invalid_statuses_sql}",
            $customer_id
        ), ARRAY_A);

        if ($wpdb->last_error) {
            $err = $wpdb->last_error;
            error_log("[mumbai_refresh_customer_metrics] DB error reading metrics for customer {$customer_id}: " . $err);
            mumbai_queue_customer_metrics_retry($customer_id, $err);
            return false;
        }
        if (!$row || (int) $row['orders_count'] === 0) {
            $del_res = $wpdb->delete($table_metrics, ['customer_id' => $customer_id], ['%d']);
            if ($del_res === false || $wpdb->last_error) {
                $err = $wpdb->last_error ?: 'Delete returned false';
                error_log("[mumbai_refresh_customer_metrics] DB error deleting metrics for customer {$customer_id}: " . $err);
                mumbai_queue_customer_metrics_retry($customer_id, $err);
                return false;
            }
            return true;
        }

        $write_res = $wpdb->replace($table_metrics, [
            'customer_id'          => $customer_id,
            'orders_count'         => (int) $row['orders_count'],
            'lifetime_spent'       => $row['lifetime_spent'],
            'last_order_date_gmt'  => $row['last_order_date_gmt'],
            'last_order_id'        => $row['last_order_id'],
            'updated_at'           => current_time('mysql', true),
        ], ['%d', '%d', '%s', '%s', '%d', '%s']);

        if ($write_res === false || $wpdb->last_error) {
            $err = $wpdb->last_error ?: 'Replace returned false';
            error_log("[mumbai_refresh_customer_metrics] DB error writing metrics for customer {$customer_id}: " . $err);
            mumbai_queue_customer_metrics_retry($customer_id, $err);
            return false;
        }

        return true;
    } finally {
        $wpdb->get_var($wpdb->prepare("SELECT RELEASE_LOCK(%s)", $lock_key));
    }
}

function mumbai_get_emergency_metrics_retry_file() {
    $dir = defined('WP_CONTENT_DIR') ? WP_CONTENT_DIR : sys_get_temp_dir();
    return rtrim($dir, '/\\') . '/.mumbai_emergency_metrics_retries.json';
}

function mumbai_record_emergency_metrics_retry($customer_id) {
    $customer_id = absint($customer_id);
    if (!$customer_id) return false;

    $file_written = false;
    // 1. Durable file fallback: survives complete MySQL crashes & connection dropouts
    // Uses flock exclusive lock to safely synchronize read-modify-write and check write success
    $file = mumbai_get_emergency_metrics_retry_file();
    try {
        $fp = @fopen($file, 'c+');
        if ($fp) {
            if (flock($fp, LOCK_EX)) {
                rewind($fp);
                $content = stream_get_contents($fp);
                $existing = [];
                if ($content) {
                    $decoded = json_decode($content, true);
                    if (is_array($decoded)) $existing = $decoded;
                }
                if (!in_array($customer_id, $existing, true)) {
                    $existing[] = $customer_id;
                    $payload = json_encode(array_values(array_unique(array_filter(array_map('absint', $existing)))));
                    ftruncate($fp, 0);
                    rewind($fp);
                    $bytes = fwrite($fp, $payload);
                    fflush($fp);
                    if ($bytes !== false && $bytes >= strlen($payload)) {
                        $file_written = true;
                    } else {
                        error_log("[mumbai_record_emergency_metrics_retry] File write incomplete for customer {$customer_id}");
                    }
                } else {
                    $file_written = true;
                }
                flock($fp, LOCK_UN);
            }
            fclose($fp);
        }
    } catch (\Throwable $t) {
        error_log("[mumbai_record_emergency_metrics_retry] File write error: " . $t->getMessage());
    }

    // 2. Option fallback: survives when queue table specifically is corrupt or locked but wp_options is readable
    try {
        $pending = get_option('mumbai_pending_customer_metrics_retries', []);
        if (!is_array($pending)) $pending = [];
        if (!in_array($customer_id, $pending, true)) {
            $pending[] = $customer_id;
            update_option('mumbai_pending_customer_metrics_retries', array_values(array_unique(array_filter(array_map('absint', $pending)))), false);
        }
    } catch (\Throwable $t) {
        // Full database outage: disk file above safely preserves the retry
    }

    return $file_written;
}

function mumbai_migrate_legacy_metrics_retries() {
    global $wpdb;
    $queue_table = mumbai_customer_metrics_queue_table_name();
    if ($wpdb->get_var($wpdb->prepare('SHOW TABLES LIKE %s', $queue_table)) !== $queue_table) {
        return;
    }

    $file = mumbai_get_emergency_metrics_retry_file();
    $file_ids = [];

    // Atomically detach the file batch under shared lock before processing
    // Truncating the file while holding flock(LOCK_EX) ensures that any concurrent writes
    // arriving during recovery will safely accumulate into the next batch rather than being wiped out.
    if (file_exists($file)) {
        $fp = @fopen($file, 'c+');
        if ($fp) {
            if (flock($fp, LOCK_EX)) {
                rewind($fp);
                $content = stream_get_contents($fp);
                if ($content) {
                    $decoded = json_decode($content, true);
                    if (is_array($decoded)) {
                        $file_ids = array_values(array_unique(array_filter(array_map('absint', $decoded))));
                    }
                }
                // Atomically detach: empty the file for incoming concurrent writes
                ftruncate($fp, 0);
                rewind($fp);
                $written = fwrite($fp, '[]');
                fflush($fp);
                if ($written === false) {
                    error_log("[mumbai_migrate_legacy_metrics_retries] Failed to clear detached batch in file");
                }
                flock($fp, LOCK_UN);
            }
            fclose($fp);
        }
    }

    // Atomically detach the option batch before processing
    $legacy = get_option('mumbai_pending_customer_metrics_retries');
    if (!is_array($legacy)) {
        $legacy = [];
    } else {
        $legacy = array_values(array_unique(array_filter(array_map('absint', $legacy))));
        // Atomically detach: delete the option so concurrent writes accumulate newly added IDs
        delete_option('mumbai_pending_customer_metrics_retries');
    }

    $all_ids = array_values(array_unique(array_merge($legacy, $file_ids)));
    if (empty($all_ids)) {
        // If file is empty and no IDs were detached, clean up the empty file
        if (file_exists($file)) {
            $should_unlink = false;
            $fp = @fopen($file, 'c+');
            if ($fp) {
                if (flock($fp, LOCK_EX)) {
                    rewind($fp);
                    $c = trim(stream_get_contents($fp));
                    $parsed = json_decode($c, true);
                    if (empty($parsed)) {
                        $should_unlink = true;
                    }
                    flock($fp, LOCK_UN);
                }
                fclose($fp);
                if ($should_unlink) {
                    @unlink($file);
                }
            }
        }
        return;
    }

    $now = current_time('mysql', true);
    $failed_file_ids = [];
    $failed_option_ids = [];

    foreach ($all_ids as $cid) {
        if ($cid <= 0) continue;

        // Replay through the same revision-incrementing upsert as a normal enqueue
        // Increments revision so an active worker holding an older revision cannot acknowledge
        // and delete this newer update upon finishing its stale calculation.
        $res = $wpdb->query($wpdb->prepare(
            "INSERT INTO {$queue_table} (customer_id, status, attempts, available_at, enqueued_at, updated_at, revision, last_error)
             VALUES (%d, 'pending', 0, %s, %s, %s, 1, 'Emergency buffer replay')
             ON DUPLICATE KEY UPDATE
                status = IF(status = 'claimed', 'claimed', 'pending'),
                available_at = IF(status = 'claimed', available_at, %s),
                enqueued_at = %s,
                updated_at = %s,
                revision = revision + 1,
                last_error = IF(%s != '', %s, last_error)",
            $cid, $now, $now, $now,
            $now, $now, $now, 'Emergency buffer replay', 'Emergency buffer replay'
        ));

        if ($res === false || !empty($wpdb->last_error)) {
            if (in_array($cid, $file_ids, true)) $failed_file_ids[] = $cid;
            if (in_array($cid, $legacy, true)) $failed_option_ids[] = $cid;
        }
    }

    // If any detached file IDs failed to queue, restore ONLY the failed IDs into the file under lock
    if (!empty($failed_file_ids)) {
        $fp = @fopen($file, 'c+');
        if ($fp) {
            if (flock($fp, LOCK_EX)) {
                rewind($fp);
                $content = stream_get_contents($fp);
                $current = [];
                if ($content) {
                    $decoded = json_decode($content, true);
                    if (is_array($decoded)) $current = $decoded;
                }
                $merged = array_values(array_unique(array_merge($current, $failed_file_ids)));
                $payload = json_encode($merged);
                ftruncate($fp, 0);
                rewind($fp);
                $written = fwrite($fp, $payload);
                fflush($fp);
                if ($written === false || $written < strlen($payload)) {
                    error_log("[mumbai_migrate_legacy_metrics_retries] Failed restoring failed retries to file");
                }
                flock($fp, LOCK_UN);
            }
            fclose($fp);
        }
    } else {
        // All detached file IDs succeeded. If no concurrent writes added new items, clean up the file
        if (file_exists($file)) {
            $should_unlink = false;
            $fp = @fopen($file, 'c+');
            if ($fp) {
                if (flock($fp, LOCK_EX)) {
                    rewind($fp);
                    $c = trim(stream_get_contents($fp));
                    $parsed = json_decode($c, true);
                    if (empty($parsed)) {
                        $should_unlink = true;
                    }
                    flock($fp, LOCK_UN);
                }
                fclose($fp);
                if ($should_unlink) {
                    @unlink($file);
                }
            }
        }
    }

    // If any detached option IDs failed to queue, restore ONLY the failed IDs into the option
    if (!empty($failed_option_ids)) {
        $current = get_option('mumbai_pending_customer_metrics_retries', []);
        if (!is_array($current)) $current = [];
        $merged = array_values(array_unique(array_merge($current, $failed_option_ids)));
        update_option('mumbai_pending_customer_metrics_retries', $merged, false);
    }
}

function mumbai_schedule_metrics_retries_wake($delay = 5) {
    $delay = max(5, (int) $delay);
    $target_time = time() + $delay;
    $next = wp_next_scheduled('mumbai_process_customer_metrics_retries');
    if ($next === false) {
        wp_schedule_single_event($target_time, 'mumbai_process_customer_metrics_retries');
    } elseif ($target_time < $next) {
        // Earlier run needed than currently scheduled; reschedule
        wp_unschedule_event($next, 'mumbai_process_customer_metrics_retries');
        wp_schedule_single_event($target_time, 'mumbai_process_customer_metrics_retries');
    }
}

function mumbai_queue_customer_metrics_retry($customer_id, $reason = '') {
    global $wpdb;
    $customer_id = absint($customer_id);
    if (!$customer_id) return false;

    $table = mumbai_customer_metrics_queue_table_name();
    $now = current_time('mysql', true);

    $has_db = !empty($wpdb) && method_exists($wpdb, 'get_var');
    $table_exists = false;
    if ($has_db) {
        $table_exists = ($wpdb->get_var($wpdb->prepare('SHOW TABLES LIKE %s', $table)) === $table);
    }

    if (!$table_exists) {
        if ($has_db) {
            mumbai_upgrade_customer_metrics_table();
            $table_exists = ($wpdb->get_var($wpdb->prepare('SHOW TABLES LIKE %s', $table)) === $table);
        }
    }

    if (!$table_exists || !$has_db || !empty($wpdb->last_error)) {
        $err = (!empty($wpdb) && !empty($wpdb->last_error)) ? $wpdb->last_error : 'Queue table unavailable or DB error';
        error_log("[mumbai_customer_metrics_queue] Failed to enqueue customer {$customer_id}: " . $err);
        mumbai_record_emergency_metrics_retry($customer_id);
        return false;
    }

    // Atomic enqueue & deduplication with per-customer revision increment
    // If the customer is already 'claimed' by an active worker, status stays 'claimed',
    // but revision is incremented so the worker's acknowledgment will detect the concurrent update!
    $enqueued = $wpdb->query($wpdb->prepare(
        "INSERT INTO {$table} (customer_id, status, attempts, available_at, enqueued_at, updated_at, revision, last_error)
         VALUES (%d, 'pending', 0, %s, %s, %s, 1, %s)
         ON DUPLICATE KEY UPDATE
            status = IF(status = 'claimed', 'claimed', 'pending'),
            available_at = IF(status = 'claimed', available_at, %s),
            enqueued_at = %s,
            updated_at = %s,
            revision = revision + 1,
            last_error = IF(%s != '', %s, last_error)",
        $customer_id, $now, $now, $now, $reason,
        $now, $now, $now, $reason, $reason
    ));

    if ($enqueued === false || !empty($wpdb->last_error)) {
        error_log("[mumbai_customer_metrics_queue] Failed to enqueue customer {$customer_id}: " . $wpdb->last_error);
        mumbai_record_emergency_metrics_retry($customer_id);
        return false;
    }

    mumbai_schedule_metrics_retries_wake(5);

    return true;
}

function mumbai_process_customer_metrics_retries() {
    global $wpdb;
    mumbai_migrate_legacy_metrics_retries();

    $table = mumbai_customer_metrics_queue_table_name();
    if ($wpdb->get_var($wpdb->prepare('SHOW TABLES LIKE %s', $table)) !== $table) {
        return;
    }

    $worker_id = wp_generate_uuid4() ?: uniqid('w_', true);
    $now = current_time('mysql', true);
    $now_ts = time();
    $stale_cutoff = gmdate('Y-m-d H:i:s', $now_ts - 120);

    // 1. Recover stale claimed leases (worker crashed or interrupted > 120s)
    $wpdb->query($wpdb->prepare(
        "UPDATE {$table}
         SET status = 'pending', claimed_by = NULL, claimed_at = NULL
         WHERE status = 'claimed' AND claimed_at < %s",
        $stale_cutoff
    ));

    // 2. Select a bounded batch of available work (limit 25)
    $batch = $wpdb->get_results($wpdb->prepare(
        "SELECT customer_id, revision, attempts
         FROM {$table}
         WHERE status = 'pending' AND available_at <= %s
         ORDER BY available_at ASC, attempts ASC
         LIMIT 25",
        $now
    ), ARRAY_A);

    if (!empty($batch)) {
        foreach ($batch as $item) {
            $cid = (int) $item['customer_id'];
            $claimed_revision = (int) ($item['revision'] ?? 1);
            $attempts = (int) $item['attempts'];

            // 3. Atomically claim work with recoverable lease and specific revision
            $claimed = $wpdb->query($wpdb->prepare(
                "UPDATE {$table}
                 SET status = 'claimed', claimed_by = %s, claimed_at = %s, updated_at = %s
                 WHERE customer_id = %d AND status = 'pending' AND available_at <= %s AND revision = %d",
                $worker_id, $now, $now, $cid, $now, $claimed_revision
            ));

            if (!$claimed) {
                continue;
            }

            // 4. Execute metrics refresh
            $success = mumbai_refresh_customer_metrics($cid);

            if ($success) {
                // 5. Remove only after successful refresh AND verify no newer enqueue arrived (revision matches)
                $deleted = $wpdb->query($wpdb->prepare(
                    "DELETE FROM {$table}
                     WHERE customer_id = %d AND status = 'claimed' AND claimed_by = %s AND revision = %d",
                    $cid, $worker_id, $claimed_revision
                ));

                if (!$deleted) {
                    // A newer enqueue arrived (revision incremented) while worker was processing!
                    // Reset status to pending with attempts = 0 so the newer update will run
                    $wpdb->query($wpdb->prepare(
                        "UPDATE {$table}
                         SET status = 'pending', claimed_by = NULL, claimed_at = NULL, attempts = 0, available_at = %s, updated_at = %s
                         WHERE customer_id = %d AND status = 'claimed' AND claimed_by = %s",
                        $now, $now, $cid, $worker_id
                    ));
                }
            } else {
                // 6. On failure: keep entry and retry with exponential backoff
                $backoff_sec = min(1800, max(15, (int) pow(2, min($attempts + 1, 8)) * 10));
                $next_avail = gmdate('Y-m-d H:i:s', $now_ts + $backoff_sec);
                $err_msg = $wpdb->last_error ?: 'Refresh failed';

                $wpdb->query($wpdb->prepare(
                    "UPDATE {$table}
                     SET status = 'pending', claimed_by = NULL, claimed_at = NULL,
                         attempts = attempts + 1, available_at = %s, updated_at = %s, last_error = %s
                     WHERE customer_id = %d AND status = 'claimed' AND claimed_by = %s",
                    $next_avail, $now, $err_msg, $cid, $worker_id
                ));
            }
        }
    }

    // 7. Retain overflow and schedule next wake accurately
    // Check if any items are ready right now
    $now_check = current_time('mysql', true);
    $remaining_ready = (int) $wpdb->get_var($wpdb->prepare(
        "SELECT COUNT(*) FROM {$table} WHERE status = 'pending' AND available_at <= %s",
        $now_check
    ));

    if ($remaining_ready > 0) {
        mumbai_schedule_metrics_retries_wake(5);
        return;
    }

    // If nothing ready right now, schedule from the EARLIEST future retry or lease expiry
    $earliest_pending = $wpdb->get_var($wpdb->prepare(
        "SELECT MIN(available_at) FROM {$table} WHERE status = 'pending' AND available_at > %s",
        $now_check
    ));
    $earliest_claimed_at = $wpdb->get_var(
        "SELECT MIN(claimed_at) FROM {$table} WHERE status = 'claimed' AND claimed_at IS NOT NULL"
    );

    $next_wake_ts = null;
    if ($earliest_pending) {
        $pts = strtotime($earliest_pending);
        if ($pts > 0) $next_wake_ts = $pts;
    }
    if ($earliest_claimed_at) {
        $lts = strtotime($earliest_claimed_at) + 120;
        if ($lts > 0) $next_wake_ts = $next_wake_ts ? min($next_wake_ts, $lts) : $lts;
    }

    if ($next_wake_ts !== null) {
        $delay = max(5, $next_wake_ts - time());
        mumbai_schedule_metrics_retries_wake($delay);
    }
}
add_action('mumbai_process_customer_metrics_retries', 'mumbai_process_customer_metrics_retries');

// Register 5-minute schedule if not present for fallback recovery
add_filter('cron_schedules', function ($schedules) {
    if (!isset($schedules['five_minutes'])) {
        $schedules['five_minutes'] = [
            'interval' => 300,
            'display'  => 'Every 5 Minutes',
        ];
    }
    return $schedules;
});

// Recurring fallback recovery cron to ensure retries or crashed worker leases never stall
add_action('mumbai_recover_customer_metrics_retries', 'mumbai_process_customer_metrics_retries');
if (!wp_next_scheduled('mumbai_recover_customer_metrics_retries')) {
    wp_schedule_event(time() + 120, 'five_minutes', 'mumbai_recover_customer_metrics_retries');
}

/** Populate metrics in bounded batches; safe to resume after a request interruption. */
function mumbai_customer_metrics_backfill_batch() {
    global $wpdb;
    $reporting_source = mumbai_reporting_orders_source();
    if (!mumbai_require_reporting_hpos()) return;
    $table_orders = $wpdb->prefix . 'wc_orders';
    $table_metrics = mumbai_customer_metrics_table_name();
    if ($wpdb->get_var($wpdb->prepare('SHOW TABLES LIKE %s', $table_orders)) !== $table_orders ||
        $wpdb->get_var($wpdb->prepare('SHOW TABLES LIKE %s', $table_metrics)) !== $table_metrics) {
        return;
    }

    $batch_size = 100;
    $last_id = (int) get_option('mumbai_customer_metrics_backfill_last_customer_id', 0);
    $customer_ids = $wpdb->get_col($wpdb->prepare(
        "SELECT DISTINCT customer_id FROM {$reporting_source} reporting_orders
         WHERE customer_id > %d ORDER BY customer_id ASC LIMIT %d",
        $last_id,
        $batch_size
    ));

    if (!empty($wpdb->last_error)) {
        wp_schedule_single_event(time() + 30, 'mumbai_customer_metrics_backfill_batch');
        return;
    }

    if (empty($customer_ids)) {
        update_option('mumbai_customer_metrics_backfill_complete', 1, false);
        delete_option('mumbai_customer_metrics_backfill_last_customer_id');
        return;
    }

    $customer_ids = array_map('absint', $customer_ids);
    $write_failed = false;
    $processed_ids = [];
    foreach ($customer_ids as $cid) {
        if (!$cid) continue;
        // Use the locked refresh function to serialize calculations and prevent overwriting newer totals
        if (mumbai_refresh_customer_metrics($cid) === false) {
            $write_failed = true;
            break;
        }
        $processed_ids[] = $cid;
    }

    if (!empty($processed_ids)) {
        update_option('mumbai_customer_metrics_backfill_last_customer_id', max($processed_ids), false);
    }

    if ($write_failed) {
        wp_schedule_single_event(time() + 30, 'mumbai_customer_metrics_backfill_batch');
        return;
    }

    update_option('mumbai_customer_metrics_backfill_last_customer_id', max($customer_ids), false);
    wp_schedule_single_event(time() + 15, 'mumbai_customer_metrics_backfill_batch');
}
add_action('mumbai_customer_metrics_backfill_batch', 'mumbai_customer_metrics_backfill_batch');

/**
 * Keep customer metrics current. Capture the pre-save owner so reassigned orders
 * refresh both the old and new customer's summary.
 */
function mumbai_capture_order_customer_before_save($order, $data_store = null) {
    global $wpdb, $mumbai_order_customer_before_save;
    if (!($order instanceof WC_Order) || !$order->get_id()) {
        return;
    }
    $table_orders = $wpdb->prefix . 'wc_orders';
    if ($wpdb->get_var($wpdb->prepare('SHOW TABLES LIKE %s', $table_orders)) !== $table_orders) {
        return;
    }
    $old_customer_id = $wpdb->get_var($wpdb->prepare("SELECT customer_id FROM {$table_orders} WHERE id = %d", $order->get_id()));
    $mumbai_order_customer_before_save[(int) $order->get_id()] = absint($old_customer_id);
}
add_action('woocommerce_before_order_object_save', 'mumbai_capture_order_customer_before_save', 5, 2);

function mumbai_refresh_order_customer_metrics_after_save($order, $data_store = null) {
    global $mumbai_order_customer_before_save;
    if (!($order instanceof WC_Order)) {
        return;
    }
    $order_id = absint($order->get_id());
    $old_customer_id = (int) ($mumbai_order_customer_before_save[$order_id] ?? 0);
    unset($mumbai_order_customer_before_save[$order_id]);
    $new_customer_id = absint($order->get_customer_id());
    if ($old_customer_id && $old_customer_id !== $new_customer_id) {
        mumbai_refresh_customer_metrics($old_customer_id);
    }
    if ($new_customer_id) {
        mumbai_refresh_customer_metrics($new_customer_id);
    }
}
add_action('woocommerce_after_order_object_save', 'mumbai_refresh_order_customer_metrics_after_save', 30, 2);

// Refund records belong to their original customer's sale, not a new order.
add_action('woocommerce_order_refunded', static function ($order_id) {
    $order = wc_get_order($order_id);
    if ($order) mumbai_refresh_customer_metrics($order->get_customer_id());
});

add_action('init', static function () {
    if (get_option('mumbai_net_metrics_v1')) return;
    delete_option('mumbai_customer_metrics_backfill_complete');
    delete_option('mumbai_customer_metrics_backfill_last_customer_id');
    if (!wp_next_scheduled('mumbai_customer_metrics_backfill_batch')) wp_schedule_single_event(time() + 10, 'mumbai_customer_metrics_backfill_batch');
    update_option('mumbai_net_metrics_v1', 1, false);
}, 25);

function mumbai_capture_deleted_order_customer($order_id) {
    global $wpdb;
    global $mumbai_deleted_order_customers;
    $table_orders = $wpdb->prefix . 'wc_orders';
    $order_id = absint($order_id);
    $customer_id = absint($wpdb->get_var($wpdb->prepare("SELECT customer_id FROM {$table_orders} WHERE id = %d", $order_id)));
    if ($customer_id) {
        $mumbai_deleted_order_customers[$order_id] = $customer_id;
    }
}
add_action('woocommerce_before_delete_order', 'mumbai_capture_deleted_order_customer', 10, 1);

function mumbai_refresh_deleted_order_customer_metrics($order_id) {
    global $mumbai_deleted_order_customers;
    $customer_id = absint($mumbai_deleted_order_customers[absint($order_id)] ?? 0);
    unset($mumbai_deleted_order_customers[absint($order_id)]);
    if ($customer_id) {
        mumbai_refresh_customer_metrics($customer_id);
    }
}
add_action('woocommerce_delete_order', 'mumbai_refresh_deleted_order_customer_metrics', 10, 1);

/**
 * REST Callback: Get registered customers list (Admin internal endpoint)
 * Database-paginated customer search and ordering backed by precomputed metrics.
 */
function mumbai_admin_customer_suggestions(WP_REST_Request $request) {
    global $wpdb;
    $query = trim(sanitize_text_field($request->get_param('search') ?? ''));
    if (strlen($query) < 2 || strlen($query) > 100) return new WP_Error('invalid_search', 'Enter at least two characters.', ['status' => 400]);
    $table = mumbai_customer_search_table_name();
    $table_exists = ($wpdb->get_var($wpdb->prepare('SHOW TABLES LIKE %s', $table)) === $table);
    $has_index = $table_exists && (bool) get_option('mumbai_customer_search_backfill_complete');

    // Primary path: High-speed fulltext search index
    if ($has_index) {
        $prefix = $wpdb->esc_like($query) . '%';
        $tokens = preg_split('/[^\p{L}\p{N}]+/u', $query, -1, PREG_SPLIT_NO_EMPTY);
        $tokens = array_values(array_filter($tokens, static function ($token) { return strlen($token) >= 3; }));
        $fulltext = implode(' ', array_map(static function ($token) { return '+' . $token . '*'; }, $tokens));
        $match = $fulltext !== '' ? $wpdb->prepare(' OR MATCH(s.search_text) AGAINST (%s IN BOOLEAN MODE)', $fulltext) : '';
        $rows = $wpdb->get_results($wpdb->prepare(
            "SELECT s.customer_id, s.display_name, s.email, s.phone_digits, s.location_key FROM {$table} s
             INNER JOIN {$wpdb->users} u ON u.ID = s.customer_id
             WHERE (s.display_name LIKE %s OR s.email LIKE %s OR s.phone_digits LIKE %s {$match})
             AND NOT EXISTS (SELECT 1 FROM {$wpdb->usermeta} c WHERE c.user_id = u.ID AND c.meta_key = %s AND (c.meta_value LIKE %s OR c.meta_value LIKE %s))
             ORDER BY CASE WHEN s.display_name = %s OR s.email = %s OR s.phone_digits = %s THEN 0 WHEN s.display_name LIKE %s THEN 1 ELSE 2 END, s.display_name, s.customer_id LIMIT 8",
            $prefix, $prefix, $prefix, $wpdb->prefix . 'capabilities', '%administrator%', '%employee%', $query, $query, $query, $prefix
        ), ARRAY_A);
        if (!$wpdb->last_error && is_array($rows)) {
            return rest_ensure_response(['success' => true, 'customers' => $rows]);
        }
    }

    // Graceful fallback: Search users directly with prefix matching (LIMIT 8) so suggestions never break
    $like = '%' . $wpdb->esc_like($query) . '%';
    $prefix = $wpdb->esc_like($query) . '%';
    $rows = $wpdb->get_results($wpdb->prepare(
        "SELECT u.ID AS customer_id, u.display_name, u.user_email AS email, '' AS phone_digits, 'unassigned' AS location_key
         FROM {$wpdb->users} u
         WHERE (u.display_name LIKE %s OR u.user_email LIKE %s OR u.user_login LIKE %s)
         AND NOT EXISTS (SELECT 1 FROM {$wpdb->usermeta} c WHERE c.user_id = u.ID AND c.meta_key = %s AND (c.meta_value LIKE %s OR c.meta_value LIKE %s))
         ORDER BY CASE WHEN u.display_name = %s OR u.user_email = %s THEN 0 WHEN u.display_name LIKE %s THEN 1 ELSE 2 END, u.display_name, u.ID
         LIMIT 8",
        $like, $like, $like,
        $wpdb->prefix . 'capabilities', '%administrator%', '%employee%',
        $query, $query, $prefix
    ), ARRAY_A);

    if ($wpdb->last_error) {
        return new WP_Error('search_unavailable', 'Customer suggestions are temporarily unavailable.', ['status' => 503]);
    }
    return rest_ensure_response(['success' => true, 'customers' => $rows ?: []]);
}

function mumbai_admin_get_customers(WP_REST_Request $request) {
    global $wpdb;
    $reporting_source = mumbai_reporting_orders_source();
    if (!mumbai_require_reporting_hpos()) return new WP_Error('hpos_required', 'Enable authoritative HPOS storage for reports.', ['status' => 503]);

    $search   = sanitize_text_field($request->get_param('search') ?? '');
    $location = sanitize_text_field($request->get_param('location') ?? '');
    $sort     = sanitize_text_field($request->get_param('sort') ?? 'ltv_desc');
    $per_page = (int) ($request->get_param('per_page') ?? 20);
    $page     = (int) ($request->get_param('page') ?? 1);

    $limit  = min(100, max(1, $per_page));
    $offset = max(0, ($page - 1) * $limit);

    $table_users    = $wpdb->users;
    $table_usermeta = $wpdb->usermeta;
    $table_orders   = $wpdb->prefix . 'wc_orders';
    $has_hpos       = ($wpdb->get_var("SHOW TABLES LIKE '{$table_orders}'") === $table_orders);
    if (!$has_hpos) {
        return new WP_Error('customer_metrics_unavailable', 'Customer order metrics require the WooCommerce HPOS orders table. Enable HPOS or restore the orders table, then retry.', ['status' => 503]);
    }
    $table_customer_metrics = mumbai_customer_metrics_table_name();
    $metrics_ready = (bool) get_option('mumbai_customer_metrics_backfill_complete') &&
        $wpdb->get_var($wpdb->prepare('SHOW TABLES LIKE %s', $table_customer_metrics)) === $table_customer_metrics;
    $table_customer_search = mumbai_customer_search_table_name();
    $table_customer_search_phones = mumbai_customer_search_phones_table_name();
    $search_table_exists = ($wpdb->get_var($wpdb->prepare('SHOW TABLES LIKE %s', $table_customer_search)) === $table_customer_search);
    $phones_table_exists = ($wpdb->get_var($wpdb->prepare('SHOW TABLES LIKE %s', $table_customer_search_phones)) === $table_customer_search_phones);
    $search_index_ready = (bool) get_option('mumbai_customer_search_backfill_complete') &&
        $search_table_exists &&
        $phones_table_exists;

    $cap_key = $wpdb->prefix . 'capabilities';
    $where_clauses = [
        $wpdb->prepare(
            "NOT EXISTS (
                SELECT 1 FROM {$table_usermeta} cap_not 
                WHERE cap_not.user_id = u.ID 
                  AND cap_not.meta_key = %s 
                  AND (cap_not.meta_value LIKE %s OR cap_not.meta_value LIKE %s)
            )",
            $cap_key,
            '%administrator%',
            '%employee%'
        ),
    ];

    $contact_priority_sql = '';

    // Search filter across display name, email, login, and usermeta
    if (!empty($search)) {
        $normalized_search = strtolower(trim($search));

        // 1. Identify input pattern
        $is_email_query = (strpos($normalized_search, '@') !== false);
        $is_complete_email = (bool) filter_var($normalized_search, FILTER_VALIDATE_EMAIL);

        // Phone pattern check: only run on phone-shaped input (mostly digits, +, -, spaces; at least 5 digits)
        $clean_phone_chars = preg_replace('/[\s\+\-\(\)]/', '', $normalized_search);
        $is_phone_shaped = (strlen($clean_phone_chars) >= 5 && ctype_digit($clean_phone_chars));

        $phone_search = '';
        if ($is_phone_shaped) {
            $digits = preg_replace('/\D/', '', $normalized_search);
            if (strlen($digits) > 10 && substr($digits, 0, 2) === '91') {
                $phone_search = substr($digits, 2);
            } elseif (strlen($digits) === 11 && substr($digits, 0, 1) === '0') {
                $phone_search = substr($digits, 1);
            } else {
                $phone_search = $digits;
            }
        }

        if ($is_complete_email) {
            // EXACT EMAIL MATCH:
            // 1. Live account user_email
            // 2. Search table indexed email (if search index ready)
            // 3. Exact historical billing email match on WooCommerce orders where customer_id > 0
            $email_exact_conditions = [
                $wpdb->prepare("u.user_email = %s", $normalized_search)
            ];
            if ($search_index_ready) {
                $email_exact_conditions[] = $wpdb->prepare(
                    "u.ID IN (SELECT customer_id FROM {$table_customer_search} WHERE email = %s)",
                    $normalized_search
                );
            }
            if ($has_hpos) {
                $email_exact_conditions[] = $wpdb->prepare(
                    "u.ID IN (SELECT DISTINCT customer_id FROM {$table_orders} WHERE billing_email = %s AND customer_id > 0)",
                    $normalized_search
                );
            }
            $where_clauses[] = '(' . implode(' OR ', $email_exact_conditions) . ')';
            $contact_priority_sql = $wpdb->prepare("(CASE WHEN u.user_email = %s THEN 0 ELSE 1 END) ASC, ", $normalized_search);

        } elseif ($is_email_query) {
            // EMAIL FRAGMENT MATCH (e.g. "rohan@", "@gmail.com"):
            // Literal email matching using LIKE (do not send through full-text token matcher!)
            $email_like = '%' . $wpdb->esc_like($normalized_search) . '%';
            $email_frag_conditions = [
                $wpdb->prepare("u.user_email LIKE %s", $email_like)
            ];
            if ($search_index_ready) {
                $email_frag_conditions[] = $wpdb->prepare(
                    "u.ID IN (SELECT customer_id FROM {$table_customer_search} WHERE email LIKE %s)",
                    $email_like
                );
            }
            $where_clauses[] = '(' . implode(' OR ', $email_frag_conditions) . ')';
            $contact_priority_sql = $wpdb->prepare("(CASE WHEN u.user_email LIKE %s THEN 0 ELSE 1 END) ASC, ", $wpdb->esc_like($normalized_search) . '%');

        } elseif ($is_phone_shaped && !empty($phone_search)) {
            // PHONE MATCHING (returns all matching accounts if number is shared across accounts):
            $phone_conditions = [];
            $is_full_phone = (strlen($phone_search) >= 10);
            if ($search_index_ready) {
                if ($is_full_phone) {
                    $phone_conditions[] = $wpdb->prepare(
                        "(u.ID IN (SELECT customer_id FROM {$table_customer_search} WHERE phone_digits = %s) OR u.ID IN (SELECT customer_id FROM {$table_customer_search_phones} WHERE phone_digits = %s))",
                        $phone_search,
                        $phone_search
                    );
                    $contact_priority_sql = $wpdb->prepare(
                        "(CASE WHEN (u.ID IN (SELECT customer_id FROM {$table_customer_search} WHERE phone_digits = %s) OR u.ID IN (SELECT customer_id FROM {$table_customer_search_phones} WHERE phone_digits = %s)) THEN 0 ELSE 1 END) ASC, ",
                        $phone_search,
                        $phone_search
                    );
                } else {
                    $phone_prefix_like = $wpdb->esc_like($phone_search) . '%';
                    $phone_conditions[] = $wpdb->prepare(
                        "(u.ID IN (SELECT customer_id FROM {$table_customer_search} WHERE phone_digits LIKE %s) OR u.ID IN (SELECT customer_id FROM {$table_customer_search_phones} WHERE phone_digits LIKE %s))",
                        $phone_prefix_like,
                        $phone_prefix_like
                    );
                }
            } else {
                // Fallback during index rebuild: extract and normalize phone values across authoritative contact sources
                // (billing_phone, _mumbai_user_profile, _mumbai_saved_addresses) consistent with mumbai_get_user_all_contact_phones().
                $cond_parts = [];

                // 1. If phones table exists and has entries, query indexed records
                if ($phones_table_exists) {
                    if ($is_full_phone) {
                        $cond_parts[] = $wpdb->prepare(
                            "u.ID IN (SELECT customer_id FROM {$table_customer_search_phones} WHERE phone_digits = %s)",
                            $phone_search
                        );
                    } else {
                        $cond_parts[] = $wpdb->prepare(
                            "u.ID IN (SELECT customer_id FROM {$table_customer_search_phones} WHERE phone_digits LIKE %s)",
                            $wpdb->esc_like($phone_search) . '%'
                        );
                    }
                }

                // 2. Match billing_phone (raw phone string cleaned of non-digits via SQL)
                $clean_meta_sql = "REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(meta_value, ' ', ''), '-', ''), '+', ''), '(', ''), ')', '')";
                if ($is_full_phone) {
                    $billing_phone_sql = $wpdb->prepare(
                        "(meta_key = 'billing_phone' AND ({$clean_meta_sql} = %s OR {$clean_meta_sql} LIKE %s))",
                        $phone_search,
                        '%' . $wpdb->esc_like($phone_search)
                    );
                } else {
                    $billing_phone_sql = $wpdb->prepare(
                        "(meta_key = 'billing_phone' AND {$clean_meta_sql} LIKE %s)",
                        '%' . $wpdb->esc_like($phone_search) . '%'
                    );
                }
                $cond_parts[] = "u.ID IN (SELECT user_id FROM {$table_usermeta} WHERE {$billing_phone_sql})";

                // 3. For structured contact metadata (_mumbai_user_profile, _mumbai_saved_addresses) not yet indexed,
                // pre-filter in SQL supporting both contiguous and formatted numbers (e.g. +91 98765 43210, 98765-43210)
                $digits_arr = str_split($phone_search);
                $like_flexible = '%' . implode('%', array_map([$wpdb, 'esc_like'], $digits_arr)) . '%';
                $structured_rows = $wpdb->get_results($wpdb->prepare(
                    "SELECT user_id, meta_key, meta_value FROM {$table_usermeta} " .
                    "WHERE meta_key IN ('_mumbai_user_profile', '_mumbai_saved_addresses') " .
                    "AND (meta_value LIKE %s OR meta_value LIKE %s)",
                    '%' . $wpdb->esc_like($phone_search) . '%',
                    $like_flexible
                ));
                $structured_uids = [];
                if (is_array($structured_rows)) {
                    foreach ($structured_rows as $row) {
                        $uid = absint(is_object($row) ? $row->user_id : ($row['user_id'] ?? 0));
                        if (!$uid) continue;
                        $meta_k = is_object($row) ? $row->meta_key : ($row['meta_key'] ?? '');
                        $meta_v = is_object($row) ? $row->meta_value : ($row['meta_value'] ?? '');
                        $data = maybe_unserialize($meta_v);
                        if (!is_array($data) && is_string($data)) {
                            $decoded = json_decode($data, true);
                            if (is_array($decoded)) $data = $decoded;
                        }
                        if (!is_array($data)) continue;

                        $candidates = [];
                        if ($meta_k === '_mumbai_user_profile') {
                            if (!empty($data['phone'])) {
                                $candidates[] = (string) $data['phone'];
                            }
                        } elseif ($meta_k === '_mumbai_saved_addresses') {
                            $addr_list = isset($data['phone']) ? [$data] : $data;
                            foreach ($addr_list as $addr) {
                                if (is_array($addr) && !empty($addr['phone'])) {
                                    $candidates[] = (string) $addr['phone'];
                                }
                            }
                        }

                        foreach ($candidates as $cand) {
                            $norm = mumbai_normalize_phone($cand);
                            if ($norm === '') continue;
                            if ($is_full_phone ? ($norm === $phone_search) : (strpos($norm, $phone_search) !== false)) {
                                $structured_uids[$uid] = true;
                                break;
                            }
                        }
                    }
                }

                $matching_structured_ids = array_keys($structured_uids);
                if (!empty($matching_structured_ids)) {
                    $structured_ids_in = implode(',', array_map('absint', $matching_structured_ids));
                    $cond_parts[] = "u.ID IN ({$structured_ids_in})";
                }

                $phone_conditions[] = '(' . implode(' OR ', $cond_parts) . ')';
                if ($is_full_phone) {
                    $contact_priority_sql = "(CASE WHEN (" . implode(' OR ', $cond_parts) . ") THEN 0 ELSE 1 END) ASC, ";
                }
            }
            $where_clauses[] = '(' . implode(' OR ', $phone_conditions) . ')';

        } else {
            // GENERAL TEXT (Name, username, location, or local part of email):
            $text_conditions = [];
            $email_like = '%' . $wpdb->esc_like($normalized_search) . '%';
            $text_conditions[] = $wpdb->prepare("u.user_email LIKE %s", $email_like);
            $text_conditions[] = $wpdb->prepare("u.display_name LIKE %s", $email_like);
            $text_conditions[] = $wpdb->prepare("u.user_login LIKE %s", $email_like);

            if ($search_index_ready) {
                // Known MySQL / English stopwords that should not be forced with '+' in boolean mode
                $stopwords = ['com', 'net', 'org', 'the', 'and', 'for', 'about', 'with', 'from', 'was', 'are', 'this', 'that', 'und'];
                $tokens = preg_split('/[^\p{L}\p{N}]+/u', $normalized_search, -1, PREG_SPLIT_NO_EMPTY);
                $tokens = array_values(array_filter($tokens, static function ($token) use ($stopwords) {
                    $len = function_exists('mb_strlen') ? mb_strlen($token) : strlen($token);
                    return $len >= 3 && !in_array($token, $stopwords, true);
                }));

                if (!empty($tokens)) {
                    $boolean_search = implode(' ', array_map(static function ($token) {
                        return '+' . preg_replace('/[^\p{L}\p{N}]/u', '', $token) . '*';
                    }, $tokens));
                    $text_conditions[] = $wpdb->prepare(
                        "u.ID IN (SELECT customer_id FROM {$table_customer_search} WHERE MATCH(search_text) AGAINST (%s IN BOOLEAN MODE))",
                        $boolean_search
                    );
                } else {
                    $prefix = $wpdb->esc_like($normalized_search) . '%';
                    $text_conditions[] = $wpdb->prepare(
                        "u.ID IN (SELECT customer_id FROM {$table_customer_search} WHERE display_name LIKE %s OR email LIKE %s OR username LIKE %s)",
                        $prefix, $prefix, $prefix
                    );
                }
            } else {
                $text_conditions[] = $wpdb->prepare(
                    "u.ID IN (SELECT DISTINCT sm.user_id FROM {$table_usermeta} sm
                     WHERE sm.meta_key IN ('first_name', 'last_name', 'billing_phone', 'billing_city', 'billing_address_1', 'billing_address_2', 'billing_postcode')
                     AND sm.meta_value LIKE %s)",
                    $email_like
                );
            }
            $where_clauses[] = '(' . implode(' OR ', $text_conditions) . ')';
        }
    }

    $loc_key = str_replace('nallasopara', 'nalasopara', strtolower(trim($location)));
    if (in_array($loc_key, ['vasai-east', 'vasai-west', 'nalasopara-east', 'nalasopara-west'], true)) {
        if (!$search_index_ready) {
            return new WP_Error('customer_location_index_pending', 'Customer locations are being indexed. Please try again shortly.', ['status' => 503]);
        }
        $where_clauses[] = $wpdb->prepare(
            "u.ID IN (SELECT customer_id FROM {$table_customer_search} WHERE location_key = %s)",
            $loc_key
        );
    }

    $invalid_statuses_sql = "('wc-pending', 'wc-cancelled', 'wc-failed', 'wc-refunded', 'wc-trash', 'wc-on-hold', 'wc-checkout-draft', 'pending', 'cancelled', 'failed', 'refunded', 'trash', 'on-hold', 'checkout-draft')";

    // HPOS order metrics are linked only by customer_id. Email matching could
    // incorrectly reattach orders from a deleted account to a later account.
    if ($metrics_ready) {
        $join_orders_sql = "LEFT JOIN (
            SELECT customer_id, orders_count, lifetime_spent,
                   last_order_date_gmt AS last_order_date, last_order_id
            FROM {$table_customer_metrics}
        ) ord ON ord.customer_id = u.ID";
    } else {
        $join_orders_sql = "LEFT JOIN (
            SELECT 
                ord_u.uid,
                COUNT(ord_u.id) AS orders_count,
                COALESCE(SUM(ord_u.total_amount), 0) AS lifetime_spent,
                MAX(ord_u.date_created_gmt) AS last_order_date,
                MAX(ord_u.id) AS last_order_id
            FROM (
                SELECT 
                    o.id,
                    o.total_amount,
                    o.date_created_gmt,
                    o.customer_id AS uid
                FROM {$reporting_source} o
                WHERE o.status NOT IN {$invalid_statuses_sql}
                  AND o.customer_id > 0
            ) ord_u
            WHERE ord_u.uid IS NOT NULL AND ord_u.uid > 0
            GROUP BY ord_u.uid
        ) ord ON ord.uid = u.ID";
    }

    // Server-side sorting
    switch ($sort) {
        case 'ltv_asc':
            $order_by = $has_hpos 
                ? 'COALESCE(ord.lifetime_spent, 0) ASC, COALESCE(ord.orders_count, 0) ASC, u.ID ASC'
                : 'u.user_registered ASC, u.ID ASC';
            break;
        case 'orders_desc':
            $order_by = $has_hpos 
                ? 'COALESCE(ord.orders_count, 0) DESC, COALESCE(ord.lifetime_spent, 0) DESC, u.ID DESC'
                : 'u.user_registered DESC, u.ID DESC';
            break;
        case 'recent':
            $order_by = $has_hpos 
                ? 'COALESCE(ord.last_order_date, u.user_registered) DESC, u.ID DESC'
                : 'u.user_registered DESC, u.ID DESC';
            break;
        case 'name_asc':
            $order_by = 'COALESCE(NULLIF(TRIM(u.display_name), ""), u.user_login) ASC, u.ID ASC';
            break;
        case 'ltv_desc':
        default:
            $order_by = $has_hpos 
                ? 'COALESCE(ord.lifetime_spent, 0) DESC, COALESCE(ord.orders_count, 0) DESC, u.ID DESC'
                : 'u.user_registered DESC, u.ID DESC';
            break;
    }

    $where_sql = implode(' AND ', $where_clauses);

    // Exact total count query across all users matching filters
    $total_count_raw = $wpdb->get_var("SELECT COUNT(*) FROM {$table_users} u WHERE {$where_sql}");
    if ($wpdb->last_error) {
        return new WP_Error("directory_count_failed", "Customer directory count query failed.", ["status" => 500]);
    }
    $total_count = (int) $total_count_raw;
    $total_pages = (int) ceil($total_count / $limit) ?: 1;

    $select_metrics = $has_hpos 
        ? "COALESCE(ord.orders_count, 0) AS orders_count,
           COALESCE(ord.lifetime_spent, 0) AS lifetime_spent,
           ord.last_order_date,
           ord.last_order_id"
        : "0 AS orders_count,
           0 AS lifetime_spent,
           NULL AS last_order_date,
           NULL AS last_order_id";

    if (!empty($contact_priority_sql)) {
        $order_by = $contact_priority_sql . $order_by;
    } elseif (!empty($normalized_search) && !$is_email_query && !$is_phone_shaped && $search_index_ready) {
        $exact_name = $normalized_search;
        $prefix_name = $wpdb->esc_like($normalized_search) . '%';
        $order_by = $wpdb->prepare(
            "CASE WHEN EXISTS (SELECT 1 FROM {$table_customer_search} name_idx WHERE name_idx.customer_id = u.ID AND name_idx.display_name = %s) THEN 0 WHEN EXISTS (SELECT 1 FROM {$table_customer_search} name_idx WHERE name_idx.customer_id = u.ID AND name_idx.display_name LIKE %s) THEN 1 ELSE 2 END ASC, ",
            $exact_name,
            $prefix_name
        ) . $order_by;
    }

    // Paginated retrieval of the exact requested slice
    $query = $wpdb->prepare(
        "SELECT 
            u.ID,
            u.user_email,
            u.display_name,
            u.user_login,
            u.user_registered,
            {$select_metrics}
        FROM {$table_users} u
        {$join_orders_sql}
        WHERE {$where_sql}
        ORDER BY {$order_by}
        LIMIT %d OFFSET %d",
        $limit,
        $offset
    );

    $rows = $wpdb->get_results($query, ARRAY_A) ?: [];

    // Prime the WordPress user metadata cache in a single bulk query for only the current page items
    $user_ids = wp_list_pluck($rows, 'ID');
    if ($wpdb->last_error) return new WP_Error("report_query_failed", "Reporting is temporarily unavailable. Check the server logs.", ["status" => 503]);
    if (!empty($user_ids)) {
        update_meta_cache('user', $user_ids);
    }

    $customers = [];

    foreach ($rows as $u) {
        $user_id = (int) $u['ID'];
        $email = strtolower(trim($u['user_email']));
        $first_name = (string) get_user_meta($user_id, 'first_name', true);
        $last_name = (string) get_user_meta($user_id, 'last_name', true);
        $display_name = trim($u['display_name']);
        if (empty($display_name)) {
            $display_name = trim("{$first_name} {$last_name}") ?: $u['user_login'];
        }

        $phone = mumbai_get_user_contact_phone($user_id);

        [$addr1, $addr2, $city, $state, $postcode] = mumbai_get_customer_directory_address($user_id);

        $state_postcode = implode(' - ', array_filter([$state, $postcode]));
        $address_parts = array_filter([$addr1, $addr2, $city, $state_postcode]);
        $full_address = implode(', ', $address_parts) ?: 'Address unavailable';
        $location = implode(', ', array_filter([$city, $state])) ?: 'Location unavailable';

        $is_suspended = mumbai_is_customer_suspended($user_id);
        $customers[] = [
            'id'              => $user_id,
            'email'           => $email,
            'name'            => $display_name,
            'first_name'      => $first_name,
            'last_name'       => $last_name,
            'phone'           => $phone,
            'location'        => $location,
            'full_address'    => $full_address,
            'registered_at'   => $u['user_registered'] ? date('c', strtotime($u['user_registered'])) : null,
            'ordersCount'     => (int) ($u['orders_count'] ?? 0),
            'lifetimeSpent'   => round((float) ($u['lifetime_spent'] ?? 0), 2),
            'lastOrderDate'   => !empty($u['last_order_date']) ? date('c', strtotime($u['last_order_date'])) : null,
            'lastOrderId'     => !empty($u['last_order_id']) ? (int) $u['last_order_id'] : null,
            'is_suspended'    => $is_suspended,
            'roles'           => ['customer'],
        ];
    }

    return rest_ensure_response([
        'success'    => true,
        'page'       => (int) $page,
        'per_page'   => (int) $limit,
        'total'      => $total_count,
        'totalPages' => $total_pages,
        'count'      => count($customers),
        'customers'  => $customers,
    ]);
}

/**
 * HPOS-Safe Analytics & Customer LTV Aggregations
 * Direct SQL aggregates over wp_wc_orders to prevent 2,000 order caps and slow loops.
 */
function mumbai_staff_update_order_status(WP_REST_Request $request) {
    global $wpdb;
    $id = absint($request['id']);
    $key = hash('sha256', 'staff-order:' . $id);
    if ((int) $wpdb->get_var($wpdb->prepare('SELECT GET_LOCK(%s, 3)', $key)) !== 1) {
        return new WP_Error('order_busy', 'Another staff member is updating this order.', ['status' => 409]);
    }
    try {
        $order = wc_get_order($id);
        if (!$order) return new WP_Error('order_missing', 'Order not found.', ['status' => 404]);
        $expected_location = $request->get_param('expected_location');
        if ($expected_location && mumbai_get_order_delivery_location_key($order) !== $expected_location) {
            return new WP_Error('order_location_changed', 'The delivery area changed. Refresh and review the order.', ['status' => 409]);
        }
        $core = $order->get_status();
        $effective = $order->get_meta('_delivery_status', true) ?: $core;
        $target = sanitize_key($request->get_param('target_status'));
        if (in_array($target, ['out-for-delivery', 'dispatched', 'completed'], true) && $order->get_meta('_payment_captured_without_delivery_slot', true) === 'yes') {
            return new WP_Error('delivery_review_required', 'Confirm delivery arrangements before dispatch.', ['status' => 409]);
        }
        $modified = $order->get_date_modified();
        $modified_gmt = $modified ? gmdate('Y-m-d\TH:i:s', $modified->getTimestamp()) : '';
        if ($request->get_param('expected_status') !== $core ||
            $request->get_param('expected_delivery_status') !== $effective ||
            $request->get_param('expected_modified') !== $modified_gmt) {
            return new WP_Error('order_changed', 'This order changed. Refresh it before updating.', ['status' => 409]);
        }
        $terminal = ['cancelled', 'refunded', 'failed'];
        if ((in_array($core, $terminal, true) || in_array($effective, $terminal, true)) && $target !== $effective) {
            return new WP_Error('terminal_order', 'A terminal order cannot be reopened.', ['status' => 409]);
        }
        if (($core === 'completed' || $effective === 'completed') && $target !== $effective) {
            $delivered_at = $order->get_meta('_delivery_completed_at', true) ?: ($order->get_date_completed() ? gmdate('c', $order->get_date_completed()->getTimestamp()) : '');
            if ($delivered_at && (time() - strtotime($delivered_at)) >= 72 * 3600) {
                return new WP_Error('order_locked', 'Status changes are locked after 72 hours (3 days) of delivery.', ['status' => 409]);
            }
        }
        $allowed = [
            'pending' => ['processing', 'packed', 'cancelled', 'failed'],
            'on-hold' => ['cancelled', 'failed'],
            'processing' => ['packed', 'out-for-delivery', 'dispatched', 'cancelled', 'failed'],
            'packed' => ['out-for-delivery', 'dispatched', 'cancelled'],
            'out-for-delivery' => ['completed', 'dispatched', 'cancelled', 'failed'],
            'dispatched' => ['completed', 'out-for-delivery', 'cancelled', 'failed'],
            'completed' => ['processing', 'packed', 'out-for-delivery', 'dispatched', 'cancelled', 'failed'],
        ];
        if ($target !== $effective && !in_array($target, $allowed[$effective] ?? [], true)) {
            return new WP_Error('invalid_transition', 'This fulfillment transition is not allowed.', ['status' => 409]);
        }
        if (in_array($target, ['processing', 'packed', 'out-for-delivery', 'dispatched', 'completed'], true) &&
            $order->get_payment_method() !== 'cod' && !$order->get_date_paid() &&
            !$order->get_transaction_id() && !$order->get_meta('_payment_verified_at', true)) {
            return new WP_Error('unpaid_order', 'Online payment has not been confirmed.', ['status' => 409]);
        }
        if ($target !== $effective) {
            $order->set_status(in_array($target, ['packed', 'out-for-delivery', 'dispatched'], true) ? 'processing' : $target);
            $order->update_meta_data('_delivery_status', $target);
            if ($target === 'completed') $order->update_meta_data('_delivery_completed_at', gmdate('c'));
            $order->save();
        }
        $controller = new WC_REST_Orders_Controller();
        return $controller->prepare_object_for_response($order, new WP_REST_Request('GET'));
    } catch (Throwable $error) {
        error_log('[Mumbai Staff] Status mutation failed: ' . $error->getMessage());
        return new WP_Error('status_unavailable', 'Could not update the order.', ['status' => 503]);
    } finally {
        $wpdb->get_var($wpdb->prepare('SELECT RELEASE_LOCK(%s)', $key));
    }
}

function mumbai_resolve_order_delivery_review(WP_REST_Request $request) {
    global $wpdb;
    $id = absint($request['id']);
    $key = hash('sha256', 'staff-order:' . $id);
    if (!$id || (int) $wpdb->get_var($wpdb->prepare('SELECT GET_LOCK(%s, 3)', $key)) !== 1) {
        return new WP_Error('order_busy', 'Could not lock this order. Please retry.', ['status' => 409]);
    }
    try {
        $order = wc_get_order($id);
        if (!$order) return new WP_Error('order_missing', 'Order not found.', ['status' => 404]);
        if ($order->get_meta('_payment_captured_without_delivery_slot', true) === 'yes') {
            if (in_array($order->get_status(), ['completed', 'cancelled', 'refunded', 'failed'], true)) {
                return new WP_Error('terminal_order', 'A completed order cannot be changed.', ['status' => 409]);
            }
            $order->update_meta_data('_payment_captured_without_delivery_slot', 'no');
            $order->update_meta_data('_delivery_review_confirmed_at', gmdate('c'));
            $order->save();
        }
        return ['success' => true];
    } catch (Throwable $error) {
        return new WP_Error('delivery_review_failed', 'Could not confirm delivery arrangements.', ['status' => 503]);
    } finally {
        $wpdb->get_var($wpdb->prepare('SELECT RELEASE_LOCK(%s)', $key));
    }
}

/**
 * Internal compare-and-update endpoint for safe payment reconciliation.
 * Takes the shared staff order lock (GET_LOCK), reloads the order, verifies
 * status, Razorpay association, currency, and total in paise before writing processing.
 */
function mumbai_internal_reconcile_order_payment(WP_REST_Request $request) {
    global $wpdb;
    $id = absint($request['id']);
    if (!$id) {
        return new WP_Error('invalid_order_id', 'Valid order ID is required.', ['status' => 400]);
    }

    $key = hash('sha256', 'staff-order:' . $id);
    if ((int) $wpdb->get_var($wpdb->prepare('SELECT GET_LOCK(%s, 3)', $key)) !== 1) {
        return new WP_Error('order_busy', 'Another staff member or reconciliation process is updating this order.', ['status' => 409]);
    }

    try {
        $order = wc_get_order($id);
        if (!$order) {
            return new WP_Error('order_read_failed', 'Could not read current order state from store database.', ['status' => 503]);
        }

        $core_status = $order->get_status();
        $delivery_status = $order->get_meta('_delivery_status', true) ?: $core_status;
        $terminal = ['completed', 'cancelled', 'refunded', 'failed'];

        // Terminal orders: safe no-op
        if (in_array($core_status, $terminal, true) || in_array($delivery_status, $terminal, true)) {
            return rest_ensure_response([
                'reconciled'   => true,
                'action'       => 'none',
                'message'      => "Order is already in a terminal state ({$core_status}).",
                'order_status' => $core_status,
            ]);
        }

        // Already in processing or fulfillment: safe no-op
        if (in_array($core_status, ['processing', 'packed', 'out-for-delivery', 'dispatched'], true) ||
            in_array($delivery_status, ['processing', 'packed', 'out-for-delivery', 'dispatched'], true)) {
            return rest_ensure_response([
                'reconciled'   => true,
                'action'       => 'none',
                'message'      => "Order is already in processing/fulfillment ({$core_status}).",
                'order_status' => $core_status,
            ]);
        }

        // Only pending or on-hold can transition to processing via reconciliation
        if ($core_status !== 'pending' && $core_status !== 'on-hold') {
            return rest_ensure_response([
                'reconciled'   => true,
                'action'       => 'none',
                'message'      => "Order status is '{$core_status}'. Cannot overwrite with processing.",
                'order_status' => $core_status,
            ]);
        }

        if ($order->get_meta('_payment_partial_refund_hold', true) === 'yes' || $order->get_meta('_payment_amount_mismatch', true) === 'yes') {
            return new WP_Error('order_review_hold', 'Order is held for manual owner/staff review.', ['status' => 409]);
        }

        // Check Razorpay order association
        $expected_rzp_order_id = sanitize_text_field($request->get_param('razorpay_order_id'));
        $order_rzp_id = $order->get_meta('_razorpay_order_id', true);
        if (!$order_rzp_id || $order_rzp_id !== $expected_rzp_order_id) {
            return new WP_Error('razorpay_order_mismatch', 'Razorpay order ID does not match current order metadata.', ['status' => 409]);
        }

        // Check currency
        $order_currency = strtoupper($order->get_currency() ?: 'INR');
        $expected_currency = strtoupper(sanitize_text_field($request->get_param('currency') ?: 'INR'));
        if ($order_currency !== $expected_currency || $expected_currency !== 'INR') {
            return new WP_Error('currency_mismatch', 'Payment currency does not match WooCommerce order currency.', ['status' => 409]);
        }

        // Check total in paise
        $order_total = (float) $order->get_total();
        $expected_amount_paise = (int) round($order_total * 100);
        $captured_amount_paise = (int) $request->get_param('captured_amount_paise');

        if ($captured_amount_paise !== $expected_amount_paise) {
            return new WP_Error(
                'amount_mismatch',
                'Payment captured on Razorpay but amount does not match WooCommerce total.',
                [
                    'status'                => 409,
                    'expected_amount_paise' => $expected_amount_paise,
                    'actual_amount_paise'   => $captured_amount_paise,
                ]
            );
        }

        // Write processing status and payment metadata under the lock
        $rzp_payment_id = sanitize_text_field($request->get_param('razorpay_payment_id'));
        $payment_method_detail = sanitize_text_field($request->get_param('payment_method_detail') ?: 'online');
        $verified_by = sanitize_text_field($request->get_param('payment_verified_by') ?: 'reconciliation');

        $order->set_status('processing');
        $order->update_meta_data('_delivery_status', 'processing');
        if (!$order->get_date_paid()) {
            $order->set_date_paid(time());
        }
        $order->set_transaction_id($rzp_payment_id);
        $order->update_meta_data('_razorpay_payment_id', $rzp_payment_id);
        $order->update_meta_data('_payment_verified_at', current_time('mysql', true));
        $order->update_meta_data('_payment_verified_by', $verified_by);
        $order->update_meta_data('_payment_method_detail', $payment_method_detail);
        $order->save();

        return rest_ensure_response([
            'reconciled'   => true,
            'action'       => 'updated_to_processing',
            'payment_id'   => $rzp_payment_id,
            'order_status' => 'processing',
            'order_id'     => $id,
        ]);
    } catch (Throwable $e) {
        error_log('[mumbai_internal_reconcile_order_payment] Error: ' . $e->getMessage());
        return new WP_Error('reconciliation_failed', 'Internal error updating order state.', ['status' => 500]);
    } finally {
        $wpdb->get_var($wpdb->prepare('SELECT RELEASE_LOCK(%s)', $key));
    }
}

/**
 * Applies full refund status or partial-refund owner-review hold under the exact
 * same staff-order MySQL lock used by employee status transitions.
 */
function mumbai_internal_sync_order_refund(WP_REST_Request $request) {
    global $wpdb;
    $id = absint($request['id']);
    if (!$id) {
        return new WP_Error('invalid_order_id', 'Valid order ID is required.', ['status' => 400]);
    }

    $mode = sanitize_text_field($request->get_param('mode') ?: 'full');
    if (!in_array($mode, ['full', 'partial_hold', 'amount_mismatch_hold'], true)) {
        return new WP_Error('invalid_mode', 'Unsupported refund/hold sync mode.', ['status' => 400]);
    }

    $key = hash('sha256', 'staff-order:' . $id);
    if ((int) $wpdb->get_var($wpdb->prepare('SELECT GET_LOCK(%s, 3)', $key)) !== 1) {
        return new WP_Error('order_busy', 'Another staff member or process is updating this order.', ['status' => 409]);
    }

    try {
        $order = wc_get_order($id);
        if (!$order) {
            return new WP_Error('order_read_failed', 'Could not read current order state from store database.', ['status' => 503]);
        }

        $core_status = $order->get_status();
        $delivery_status = $order->get_meta('_delivery_status', true) ?: $core_status;
        $note = sanitize_textarea_field((string) $request->get_param('note'));
        $refund_id = sanitize_text_field((string) $request->get_param('refund_id'));

        if ($mode === 'full') {
            $changed = ($core_status !== 'refunded' || $delivery_status !== 'refunded');
            if ($changed) {
                $order->set_status('refunded');
                $order->update_meta_data('_delivery_status', 'refunded');
                $order->save();
                if ($note !== '') {
                    $order->add_order_note($note, false);
                }
            }
            return rest_ensure_response([
                'synced'       => true,
                'action'       => $changed ? 'refunded' : 'already_refunded',
                'order_status' => 'refunded',
                'order_id'     => $id,
            ]);
        }

        if ($mode === 'amount_mismatch_hold') {
            $changed = ($core_status !== 'on-hold' || $delivery_status !== 'on-hold');
            $order->set_status('on-hold');
            $order->update_meta_data('_delivery_status', 'on-hold');
            $order->update_meta_data('_payment_amount_mismatch', 'yes');
            $order->save();
            if ($note !== '' && $changed) {
                $order->add_order_note($note, false);
            }
            return rest_ensure_response([
                'synced'       => true,
                'action'       => 'held_amount_mismatch',
                'order_status' => 'on-hold',
                'order_id'     => $id,
            ]);
        }

        // partial_hold: block dispatch ONLY for orders not already shipped/terminal
        $shipped_or_terminal = ['completed', 'dispatched', 'out-for-delivery', 'refunded', 'cancelled', 'failed', 'trash'];
        if (in_array($core_status, $shipped_or_terminal, true) || in_array($delivery_status, $shipped_or_terminal, true)) {
            $recorded_ref = $order->get_meta('_payment_partial_refund_last_id', true);
            if ($refund_id && $recorded_ref !== $refund_id) {
                $order->update_meta_data('_payment_partial_refund_last_id', $refund_id);
                $order->save();
                if ($note !== '') {
                    $order->add_order_note($note, false);
                }
            }
            return rest_ensure_response([
                'synced'       => true,
                'action'       => 'noted_fulfilled_or_terminal',
                'order_status' => $delivery_status,
                'order_id'     => $id,
            ]);
        }

        $changed = ($core_status !== 'on-hold' || $delivery_status !== 'on-hold' || $order->get_meta('_payment_partial_refund_hold', true) !== 'yes');
        $order->set_status('on-hold');
        $order->update_meta_data('_delivery_status', 'on-hold');
        $order->update_meta_data('_payment_partial_refund_hold', 'yes');
        if ($refund_id !== '') {
            $order->update_meta_data('_payment_partial_refund_last_id', $refund_id);
        }
        $order->save();
        if ($note !== '' && $changed) {
            $order->add_order_note($note, false);
        }

        return rest_ensure_response([
            'synced'       => true,
            'action'       => 'held_partial_refund',
            'order_status' => 'on-hold',
            'order_id'     => $id,
        ]);
    } catch (Throwable $e) {
        error_log('[mumbai_internal_sync_order_refund] Error: ' . $e->getMessage());
        return new WP_Error('refund_sync_failed', 'Internal error updating order refund state.', ['status' => 500]);
    } finally {
        $wpdb->get_var($wpdb->prepare('SELECT RELEASE_LOCK(%s)', $key));
    }
}

/**
 * Lists recent paid, unfulfilled WooCommerce orders (including packed) with a Razorpay order ID
 * using a stable (date_created_gmt, order_id) keyset cursor so new orders or 100+ same-second
 * orders never shift pagination offsets or loop.
 */
function mumbai_internal_list_unfulfilled_razorpay_orders(WP_REST_Request $request) {
    if (!function_exists('wc_get_orders')) {
        return new WP_Error('commerce_unavailable', 'WooCommerce orders unavailable.', ['status' => 503]);
    }
    $limit = min(50, max(1, absint($request->get_param('limit') ?: 25)));
    $days = min(30, max(1, absint($request->get_param('days') ?: 14)));
    $cursor = sanitize_text_field((string) $request->get_param('cursor'));
    $min_ts = time() - ($days * DAY_IN_SECONDS);

    $cursor_data = null;
    if ($cursor !== '') {
        if (!preg_match('/^(\d{1,10}):(\d+)$/', $cursor, $m) || (int) $m[1] <= 0 || (int) $m[2] <= 0) {
            return new WP_Error('invalid_cursor', 'Invalid refund scan cursor.', ['status' => 400]);
        }
        $cursor_data = ['date_gmt' => gmdate('Y-m-d H:i:s', (int) $m[1]), 'id' => (int) $m[2]];
    }

    $token = 'mumbai_alarm_' . wp_generate_password(16, false);
    $query_args = [
        'status'             => ['wc-processing', 'wc-on-hold', 'wc-pending'],
        'limit'              => $limit + 1,
        'orderby'            => 'date',
        'order'              => 'DESC',
        'date_created'       => '>' . $min_ts,
        'mumbai_alarm_token' => $token,
        'meta_query'         => [
            [
                'key'     => '_razorpay_order_id',
                'compare' => 'EXISTS',
            ],
        ],
        'return'             => 'objects',
    ];
    $keyset_applied = false;
    $hpos_filter = function ($clauses, $query = null, $hpos_args = []) use ($cursor_data, $token, &$keyset_applied) {
        $is_match =
            (is_object($query) && method_exists($query, 'get') && $query->get('mumbai_alarm_token') === $token) ||
            (isset($hpos_args['mumbai_alarm_token']) && $hpos_args['mumbai_alarm_token'] === $token);
        if ($is_match) {
            mumbai_apply_packing_alarm_clauses($clauses, $cursor_data, 'hpos');
            $keyset_applied = true;
        }
        return $clauses;
    };
    $posts_filter = function ($clauses, $wp_query = null) use ($cursor_data, $token, &$keyset_applied) {
        if (is_object($wp_query) && method_exists($wp_query, 'get') && $wp_query->get('mumbai_alarm_token') === $token) {
            mumbai_apply_packing_alarm_clauses($clauses, $cursor_data, 'legacy');
            $keyset_applied = true;
        }
        return $clauses;
    };
    add_filter('woocommerce_orders_table_query_clauses', $hpos_filter, 10, 3);
    add_filter('posts_clauses', $posts_filter, 10, 2);
    try {
        $orders = wc_get_orders($query_args);
    } finally {
        remove_filter('woocommerce_orders_table_query_clauses', $hpos_filter, 10);
        remove_filter('posts_clauses', $posts_filter, 10);
    }
    global $wpdb;
    if (!$keyset_applied || $wpdb->last_error || !is_array($orders)) {
        return new WP_Error('refund_scan_unavailable', 'Could not safely query refund scan orders.', ['status' => 503]);
    }

    $items = [];
    $kept_meta = [];
    $has_more = false;
    foreach ($orders as $order) {
        $created = $order->get_date_created();
        $created_ts = $created ? (int) $created->getTimestamp() : 0;
        if ($created_ts < $min_ts) {
            continue;
        }
        $rzp_order_id = (string) $order->get_meta('_razorpay_order_id', true);
        if ($rzp_order_id === '') {
            continue;
        }
        if (count($items) >= $limit) {
            $has_more = true;
            break;
        }
        $delivery_status = strtolower((string) ($order->get_meta('_delivery_status', true) ?: $order->get_status()));
        $order_id = (int) $order->get_id();
        $items[] = [
            'id'                  => $order_id,
            'customer_id'         => (int) $order->get_customer_id(),
            'status'              => $order->get_status(),
            'delivery_status'     => $delivery_status,
            'rzp_order_id'        => $rzp_order_id,
            'rzp_payment_id'      => (string) ($order->get_meta('_razorpay_payment_id', true) ?: $order->get_transaction_id()),
            'partial_refund_hold' => ($order->get_meta('_payment_partial_refund_hold', true) === 'yes'),
        ];
        $kept_meta[] = ['id' => $order_id, 'ts' => $created_ts];
    }

    $next_cursor = '';
    if ($has_more && !empty($kept_meta)) {
        $last = end($kept_meta);
        $last_ts = (int) $last['ts'];
        $next_cursor = $last_ts . ':' . (int) $last['id'];
    }

    return rest_ensure_response([
        'success'     => true,
        'orders'      => $items,
        'has_more'    => $has_more,
        'next_cursor' => $next_cursor,
    ]);
}

/** Compare and replace while holding the same authoritative stock row used by WooCommerce. */
function mumbai_staff_adjust_product(WP_REST_Request $request) {
    global $wpdb;
    $product = wc_get_product(absint($request['id']));
    $payload = $request->get_json_params();
    if (!$product || !array_key_exists('expected_stock_quantity', $payload) ||
        !isset($payload['stock_quantity']) || !is_numeric($payload['stock_quantity']) || (float) $payload['stock_quantity'] < 0) {
        return new WP_Error('invalid_stock', 'Refresh the product and provide a valid stock quantity.', ['status' => 400]);
    }
    if ($wpdb->query('START TRANSACTION') === false) return new WP_Error('stock_unavailable', 'Inventory is unavailable.', ['status' => 503]);
    try {
        $managed_id = $product->get_stock_managed_by_id();
        $stock = $wpdb->get_var(WC_Data_Store::load('product')->get_query_for_stock($managed_id) . ' FOR UPDATE');
        if ($stock === null || $wpdb->last_error) throw new RuntimeException('Could not lock stock row.');
        if (($payload['expected_stock_quantity'] === null && $product->managing_stock()) ||
            ($payload['expected_stock_quantity'] !== null && (float) $stock !== (float) $payload['expected_stock_quantity'])) {
            $wpdb->query('ROLLBACK');
            return new WP_Error('stock_changed', 'Stock changed since you opened this product. Refresh and review the new quantity.', [
                'status' => 409,
                'current_stock' => (float) $stock,
            ]);
        }
        if ((float) $payload['stock_quantity'] < (float) wc_get_held_stock_quantity(wc_get_product($managed_id))) {
            $wpdb->query('ROLLBACK');
            return new WP_Error('stock_reserved', 'This quantity is reserved by active checkouts. Review those orders before reducing stock.', ['status' => 409]);
        }
        unset($payload['expected_stock_quantity']);
        $update = new WP_REST_Request('PUT');
        $update->set_param('context', 'edit');
        $update->set_param('id', $product->get_id());
        foreach ($payload as $name => $value) $update->set_param($name, $value);
        $response = (new WC_REST_Products_Controller())->update_item($update);
        if (is_wp_error($response)) { $wpdb->query('ROLLBACK'); return $response; }
        if ($wpdb->query('COMMIT') === false) throw new RuntimeException('Stock commit failed.');
        return $response;
    } catch (Throwable $error) {
        $wpdb->query('ROLLBACK');
        wc_delete_product_transients($product->get_id());
        error_log('[Mumbai Staff] Stock adjustment failed: ' . $error->getMessage());
        return new WP_Error('stock_unavailable', 'Could not safely update stock.', ['status' => 503]);
    }
}

function mumbai_admin_get_analytics_summary(WP_REST_Request $request) {
    global $wpdb;
    $reporting_source = mumbai_reporting_orders_source(true);
    if (!mumbai_require_reporting_hpos()) return new WP_Error('hpos_required', 'Enable authoritative HPOS storage for reports.', ['status' => 503]);

    $type = sanitize_text_field($request->get_param('type') ?? 'all');
    $table_orders = $wpdb->prefix . 'wc_orders';
    $has_hpos = ($wpdb->get_var("SHOW TABLES LIKE '{$table_orders}'") === $table_orders);

    if (!$has_hpos) {
        return rest_ensure_response([
            'success'  => false,
            'fallback' => true,
            'message'  => 'HPOS orders table not available',
        ]);
    }

    $invalid_statuses_sql = "('wc-pending', 'wc-cancelled', 'wc-failed', 'wc-refunded', 'wc-trash', 'wc-on-hold', 'wc-checkout-draft', 'pending', 'cancelled', 'failed', 'refunded', 'trash', 'on-hold', 'checkout-draft')";

    // Customer LTV aggregations across entire store history (for Admin Customer Directory)
    if ($type === 'customer_ltv') {
        $ltv_rows = $wpdb->get_results(
            "SELECT 
                customer_id,
                COUNT(id) AS ordersCount,
                COALESCE(SUM(total_amount), 0) AS lifetimeSpent,
                MAX(date_created_gmt) AS lastOrderDate,
                MAX(id) AS lastOrderId
             FROM {$reporting_source} reporting_orders
             WHERE status NOT IN {$invalid_statuses_sql}
               AND customer_id > 0
             GROUP BY customer_id",
            ARRAY_A
        );
    if ($wpdb->last_error) return new WP_Error("report_query_failed", "Reporting is temporarily unavailable. Check the server logs.", ["status" => 503]);

        return rest_ensure_response([
            'success'      => true,
            'customer_ltv' => $ltv_rows ?: [],
        ]);
    }

    $table_meta = $wpdb->prefix . 'wc_orders_meta';
    $has_meta = ($wpdb->get_var("SHOW TABLES LIKE '{$table_meta}'") === $table_meta);

    // Single-pass authoritative order status query respecting operational delivery status overrides
    if ($has_meta) {
        $status_rows = $wpdb->get_results(
            "SELECT 
                CASE WHEN REPLACE(o.status, 'wc-', '') IN ('cancelled','failed','refunded','completed') THEN REPLACE(o.status, 'wc-', '') ELSE LOWER(TRIM(COALESCE(NULLIF(dm.meta_value, ''), REPLACE(o.status, 'wc-', '')))) END AS clean_status,
                COUNT(o.id) AS count,
                COALESCE(SUM(o.total_amount), 0) AS total_revenue
             FROM {$reporting_source} o
             LEFT JOIN (SELECT order_id, MAX(meta_value) AS meta_value FROM {$table_meta} WHERE meta_key = '_delivery_status' GROUP BY order_id) dm ON dm.order_id = o.id
             GROUP BY clean_status",
            ARRAY_A
        );
    if ($wpdb->last_error) return new WP_Error("report_query_failed", "Reporting is temporarily unavailable. Check the server logs.", ["status" => 503]);
    } else {
        $status_rows = $wpdb->get_results(
            "SELECT 
                LOWER(TRIM(REPLACE(status, 'wc-', ''))) AS clean_status,
                COUNT(id) AS count,
                COALESCE(SUM(total_amount), 0) AS total_revenue
             FROM {$reporting_source} reporting_orders
             GROUP BY clean_status",
            ARRAY_A
        );
    if ($wpdb->last_error) return new WP_Error("report_query_failed", "Reporting is temporarily unavailable. Check the server logs.", ["status" => 503]);
    }
    $valid_revenue_where = "o.currency = 'INR' AND o.status IN ('wc-processing', 'wc-completed', 'processing', 'completed')";

    $status_counts = [
        'completed'        => 0,
        'processing'       => 0,
        'packed'           => 0,
        'on-hold'          => 0,
        'out-for-delivery' => 0,
        'dispatched'       => 0,
        'cancelled'        => 0,
        'refunded'         => 0,
        'failed'           => 0,
        'total'            => 0,
    ];
    $completed_revenue = 0.0;
    $total_orders = 0;

    if ($status_rows) {
        foreach ($status_rows as $row) {
            $s = $row['clean_status'];
            $c = (int) $row['count'];
            $r = (float) $row['total_revenue'];
            $total_orders += $c;

            // Normalize status aliases
            if ($s === 'delivered') {
                $s = 'completed';
            } elseif ($s === 'out_for_delivery') {
                $s = 'out-for-delivery';
            }

            if (isset($status_counts[$s])) {
                $status_counts[$s] += $c;
            }
            if ($s === 'completed') {
                $completed_revenue += $r;
            }
        }
    }
    $status_counts['total'] = $total_orders;

    // Revenue aggregations on valid orders (excluding cancelled/refunded/failed orders)
    $table_operational = $wpdb->prefix . 'wc_order_operational_data';
    $has_operational = ($wpdb->get_var("SHOW TABLES LIKE '{$table_operational}'") === $table_operational);

    if ($has_operational) {
        $rev_row = $wpdb->get_row(
            "SELECT 
                COALESCE(SUM(o.total_amount), 0) AS total_revenue,
                COALESCE(SUM(op.shipping_total_amount), 0) AS shipping_revenue,
                COALESCE(SUM(op.discount_total_amount), 0) AS discount_total,
                COUNT(o.id) AS valid_order_count
             FROM {$reporting_source} o
             LEFT JOIN {$table_operational} op ON op.order_id = o.id
             WHERE {$valid_revenue_where}",
            ARRAY_A
        );
    if ($wpdb->last_error) return new WP_Error("report_query_failed", "Reporting is temporarily unavailable. Check the server logs.", ["status" => 503]);
    } else {
        $rev_row = $wpdb->get_row(
            "SELECT 
                COALESCE(SUM(o.total_amount), 0) AS total_revenue,
                0 AS shipping_revenue,
                0 AS discount_total,
                COUNT(o.id) AS valid_order_count
             FROM {$reporting_source} o
             WHERE {$valid_revenue_where}",
            ARRAY_A
        );
    if ($wpdb->last_error) return new WP_Error("report_query_failed", "Reporting is temporarily unavailable. Check the server logs.", ["status" => 503]);
    }

    $total_revenue = (float) ($rev_row['total_revenue'] ?? 0);
    $shipping_revenue = (float) ($rev_row['shipping_revenue'] ?? 0);
    $discount_total = (float) ($rev_row['discount_total'] ?? 0);
    $valid_order_count = (int) ($rev_row['valid_order_count'] ?? 0);
    $avg_order_value = $valid_order_count > 0 ? round($total_revenue / $valid_order_count, 2) : 0;

    // Today's Sales in IST (respecting operational status overrides)
    $today_after = $request->get_param('today_after') ? gmdate('Y-m-d H:i:s', strtotime($request->get_param('today_after'))) : '';
    $today_before = $request->get_param('today_before') ? gmdate('Y-m-d H:i:s', strtotime($request->get_param('today_before'))) : '';
    $today_sales = 0.0;
    if (!empty($today_after) && !empty($today_before)) {
        $today_row = $wpdb->get_row($wpdb->prepare(
            "SELECT COALESCE(SUM(o.total_amount), 0) AS today_sales
             FROM {$reporting_source} o
             WHERE o.date_created_gmt >= %s AND o.date_created_gmt <= %s
               AND {$valid_revenue_where}",
            $today_after,
            $today_before
        ), ARRAY_A);
    if ($wpdb->last_error) return new WP_Error("report_query_failed", "Reporting is temporarily unavailable. Check the server logs.", ["status" => 503]);
        $today_sales = (float) ($today_row['today_sales'] ?? 0);
    }

    // Month's Sales in IST (respecting operational status overrides)
    $month_after = $request->get_param('month_after') ? gmdate('Y-m-d H:i:s', strtotime($request->get_param('month_after'))) : '';
    $month_before = $request->get_param('month_before') ? gmdate('Y-m-d H:i:s', strtotime($request->get_param('month_before'))) : '';
    $month_sales = 0.0;
    $month_orders = 0;
    if (!empty($month_after) && !empty($month_before)) {
        $month_row = $wpdb->get_row($wpdb->prepare(
            "SELECT COALESCE(SUM(o.total_amount), 0) AS month_sales, COUNT(o.id) AS month_orders
             FROM {$reporting_source} o
             WHERE o.date_created_gmt >= %s AND o.date_created_gmt < %s
               AND {$valid_revenue_where}",
            $month_after,
            $month_before
        ), ARRAY_A);
    if ($wpdb->last_error) return new WP_Error("report_query_failed", "Reporting is temporarily unavailable. Check the server logs.", ["status" => 503]);
        $month_sales = (float) ($month_row['month_sales'] ?? 0);
        $month_orders = (int) ($month_row['month_orders'] ?? 0);
    }

    // Last 7 Days Daily Sales in IST (for Overview and Analytics trend charts)
    $daily_sales_rows = $wpdb->get_results(
        "SELECT 
            DATE(DATE_ADD(o.date_created_gmt, INTERVAL 330 MINUTE)) AS ist_date,
            COUNT(o.id) AS orders_count,
            COALESCE(SUM(o.total_amount), 0) AS daily_revenue
         FROM {$reporting_source} o
         WHERE o.date_created_gmt >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 8 DAY)
           AND {$valid_revenue_where}
         GROUP BY ist_date
         ORDER BY ist_date ASC",
        ARRAY_A
    );
    if ($wpdb->last_error) return new WP_Error("report_query_failed", "Reporting is temporarily unavailable. Check the server logs.", ["status" => 503]);

    $weekly_trend = [];
    if ($daily_sales_rows) {
        foreach ($daily_sales_rows as $ds) {
            $weekly_trend[$ds['ist_date']] = [
                'date'    => $ds['ist_date'],
                'orders'  => (int) $ds['orders_count'],
                'revenue' => round((float) $ds['daily_revenue'], 2),
            ];
        }
    }

    $summary_payload = [
        'success'           => true,
        'totalRevenue'      => round($total_revenue, 2),
        'completedRevenue'  => round($completed_revenue, 2),
        'shippingRevenue'   => round($shipping_revenue, 2),
        'discountTotal'     => round($discount_total, 2),
        'todaySales'        => round($today_sales, 2),
        'monthSales'        => round($month_sales, 2),
        'monthOrdersCount'  => $month_orders,
        'validOrderCount'   => $valid_order_count,
        'totalOrders'       => $total_orders,
        'avgOrderValue'     => $avg_order_value,
        'statusCounts'      => $status_counts,
        'weeklyTrend'       => $weekly_trend,
        'wp_timezone'      => wp_timezone_string(),
        'gmt_offset'        => (float) get_option('gmt_offset', 0),
    ];
    if ($request->get_param('scope') === 'overview') return rest_ensure_response($summary_payload);

    // Payment methods breakdown (valid orders only)
    $payment_rows = $wpdb->get_results(
        "SELECT 
            o.payment_method,
            COUNT(o.id) AS count,
            COALESCE(SUM(o.total_amount), 0) AS revenue
         FROM {$reporting_source} o
         WHERE {$valid_revenue_where}
         GROUP BY o.payment_method",
        ARRAY_A
    );
    if ($wpdb->last_error) return new WP_Error("report_query_failed", "Reporting is temporarily unavailable. Check the server logs.", ["status" => 503]);

    $cod_count = 0;
    $cod_revenue = 0.0;
    $online_count = 0;
    $online_revenue = 0.0;

    if ($payment_rows) {
        foreach ($payment_rows as $pr) {
            $pm = strtolower($pr['payment_method'] ?? '');
            $c = (int) $pr['count'];
            $r = (float) $pr['revenue'];
            if (strpos($pm, 'cod') !== false || strpos($pm, 'cash') !== false) {
                $cod_count += $c;
                $cod_revenue += $r;
            } else {
                $online_count += $c;
                $online_revenue += $r;
            }
        }
    }

    // Top Customers by spend
    $table_addresses = $wpdb->prefix . 'wc_order_addresses';
    $has_addresses = ($wpdb->get_var("SHOW TABLES LIKE '{$table_addresses}'") === $table_addresses);

    if ($has_addresses) {
        $top_customers_rows = $wpdb->get_results(
            "SELECT 
                LOWER(TRIM(o.billing_email)) AS email,
                COUNT(o.id) AS ordersCount,
                ROUND(COALESCE(SUM(o.total_amount), 0)) AS lifetimeSpent,
                MAX(TRIM(CONCAT(COALESCE(addr.first_name, ''), ' ', COALESCE(addr.last_name, '')))) AS name
             FROM {$reporting_source} o
             LEFT JOIN {$table_addresses} addr ON addr.order_id = o.id AND addr.address_type = 'billing'
             WHERE o.status NOT IN {$invalid_statuses_sql}
               AND o.billing_email != ''
             GROUP BY LOWER(TRIM(o.billing_email))
             ORDER BY lifetimeSpent DESC
             LIMIT 5",
            ARRAY_A
        );
    if ($wpdb->last_error) return new WP_Error("report_query_failed", "Reporting is temporarily unavailable. Check the server logs.", ["status" => 503]);
    } else {
        $top_customers_rows = $wpdb->get_results(
            "SELECT 
                LOWER(TRIM(billing_email)) AS email,
                COUNT(id) AS ordersCount,
                ROUND(COALESCE(SUM(total_amount), 0)) AS lifetimeSpent,
                '' AS name
             FROM {$reporting_source} reporting_orders
             WHERE status NOT IN {$invalid_statuses_sql}
               AND billing_email != ''
             GROUP BY LOWER(TRIM(billing_email))
             ORDER BY lifetimeSpent DESC
             LIMIT 5",
            ARRAY_A
        );
    if ($wpdb->last_error) return new WP_Error("report_query_failed", "Reporting is temporarily unavailable. Check the server logs.", ["status" => 503]);
    }

    $top_customers = [];
    if ($top_customers_rows) {
        foreach ($top_customers_rows as $c) {
            $c_name = trim($c['name'] ?? '');
            if (!$c_name && !empty($c['email'])) {
                $email_prefix = explode('@', $c['email'])[0];
                $c_name = ucwords(str_replace(['.', '_', '-'], ' ', $email_prefix));
            }
            $top_customers[] = [
                'email'         => $c['email'],
                'name'          => $c_name ?: 'Customer',
                'ordersCount'   => (int) $c['ordersCount'],
                'lifetimeSpent' => (int) round((float) $c['lifetimeSpent']),
            ];
        }
    }

    // Repeat customer stats
    $repeat_row = $wpdb->get_row(
        "SELECT 
            COUNT(*) AS total_customers,
            SUM(CASE WHEN order_count > 1 THEN 1 ELSE 0 END) AS repeat_customers
         FROM (
            SELECT LOWER(TRIM(billing_email)) AS email, COUNT(id) AS order_count
            FROM {$reporting_source} reporting_orders
            WHERE status NOT IN {$invalid_statuses_sql}
              AND billing_email != ''
            GROUP BY LOWER(TRIM(billing_email))
         ) AS cust_stats",
        ARRAY_A
    );
    if ($wpdb->last_error) return new WP_Error("report_query_failed", "Reporting is temporarily unavailable. Check the server logs.", ["status" => 503]);
    $total_unique_cust = (int) ($repeat_row['total_customers'] ?? 0);
    $repeat_cust = (int) ($repeat_row['repeat_customers'] ?? 0);
    $repeat_rate = $total_unique_cust > 0 ? (int) round(($repeat_cust / $total_unique_cust) * 100) : 0;

    // Top Products from order items
    $table_items = $wpdb->prefix . 'woocommerce_order_items';
    $table_itemmeta = $wpdb->prefix . 'woocommerce_order_itemmeta';
    $has_items = ($wpdb->get_var("SHOW TABLES LIKE '{$table_items}'") === $table_items);

    $table_itemmeta = mumbai_reporting_itemmeta_source();
    $top_products = [];
    if ($has_items) {
        $top_product_rows = $wpdb->get_results(
            "SELECT 
                meta_prod.meta_value AS id,
                items.order_item_name AS name,
                SUM(CAST(meta_qty.meta_value AS SIGNED)) AS totalQuantitySold,
                SUM(CAST(meta_total.meta_value AS DECIMAL(10,2))) AS totalRevenue
             FROM {$table_items} items
             JOIN {$table_orders} o ON items.order_id = o.id
             JOIN {$table_itemmeta} meta_prod ON items.order_item_id = meta_prod.order_item_id AND meta_prod.meta_key = '_product_id'
             LEFT JOIN {$table_itemmeta} meta_qty ON items.order_item_id = meta_qty.order_item_id AND meta_qty.meta_key = '_qty'
             LEFT JOIN {$table_itemmeta} meta_total ON items.order_item_id = meta_total.order_item_id AND meta_total.meta_key = '_line_total'
             WHERE o.status NOT IN {$invalid_statuses_sql}
             GROUP BY meta_prod.meta_value, items.order_item_name
             ORDER BY totalQuantitySold DESC, totalRevenue DESC
             LIMIT 5",
            ARRAY_A
        );
    if ($wpdb->last_error) return new WP_Error("report_query_failed", "Reporting is temporarily unavailable. Check the server logs.", ["status" => 503]);
        if ($top_product_rows) {
            foreach ($top_product_rows as $tpr) {
                $top_products[] = [
                    'id'                => (int) $tpr['id'],
                    'name'              => $tpr['name'],
                    'totalQuantitySold' => (int) $tpr['totalQuantitySold'],
                    'totalRevenue'      => (int) round((float) $tpr['totalRevenue']),
                    'image'             => null,
                ];
            }
        }
    }

    return rest_ensure_response($summary_payload + [
        'payments'          => [
            'cod'    => ['count' => $cod_count, 'revenue' => round($cod_revenue, 2)],
            'online' => ['count' => $online_count, 'revenue' => round($online_revenue, 2)],
        ],
        'topProducts'       => $top_products,
        'topCustomers'      => $top_customers ?: [],
        'customerMetrics'   => [
            'totalUniqueCustomers' => $total_unique_cust,
            'repeatCustomerRate'   => $repeat_rate,
        ],
    ]);
}

function mumbai_prepare_sales_reporting() {
    global $wpdb;
    if (!get_option('mumbai_payment_clock_utc_v1')) return;
    if (!get_option('mumbai_sales_reporting_schema_v1')) {
        $lock = $wpdb->prefix . 'mumbai_sales_reporting';
        if ((int) $wpdb->get_var($wpdb->prepare('SELECT GET_LOCK(%s, 0)', $lock)) !== 1) return;
        try {
            if (!get_option('mumbai_sales_reporting_schema_v1')) {
                $refunds = $wpdb->prefix . 'mumbai_sales_refunds';
                $captures = $wpdb->prefix . 'mumbai_sales_captures';
                $intents = $wpdb->prefix . 'mumbai_payment_intents';
                $collation = $wpdb->get_charset_collate();
                $created = $wpdb->query("CREATE TABLE IF NOT EXISTS {$refunds} (
                    refund_id varchar(64) NOT NULL PRIMARY KEY,
                    payment_id varchar(64) NOT NULL,
                    amount_paise bigint unsigned NOT NULL,
                    occurred_at datetime NOT NULL,
                    KEY payment_refunds (payment_id, amount_paise),
                    KEY refund_date (occurred_at)
                ) ENGINE=InnoDB {$collation}");
                if ($created === false) return;
                if ($wpdb->query("CREATE TABLE IF NOT EXISTS {$captures} (
                    payment_id varchar(64) NOT NULL PRIMARY KEY,
                    amount_paise bigint unsigned NOT NULL,
                    occurred_at datetime NOT NULL,
                    KEY capture_date (occurred_at)
                ) ENGINE=InnoDB {$collation}") === false) return;
                $index = $wpdb->get_var("SHOW INDEX FROM {$intents} WHERE Key_name = 'sales_first_paid'");
                if ($wpdb->last_error) return;
                if ($index === null && $wpdb->query("ALTER TABLE {$intents} ADD INDEX sales_first_paid (first_paid_at), ALGORITHM=INPLACE, LOCK=NONE") === false) return;
                update_option('mumbai_sales_reporting_schema_v1', 1, false);
            }
        } finally {
            $wpdb->get_var($wpdb->prepare('SELECT RELEASE_LOCK(%s)', $lock));
        }
    }
    if (!get_option('mumbai_sales_payment_backfill_done') && !wp_next_scheduled('mumbai_sales_payment_backfill')) {
        wp_schedule_single_event(time() + 5, 'mumbai_sales_payment_backfill');
    }
}
add_action('mumbai_prepare_sales_reporting', 'mumbai_prepare_sales_reporting');
add_action('init', static function () {
    if (get_option('mumbai_payment_clock_utc_v1') &&
        !get_option('mumbai_sales_payment_backfill_done') &&
        !wp_next_scheduled('mumbai_prepare_sales_reporting') &&
        !wp_next_scheduled('mumbai_sales_payment_backfill')) {
        wp_schedule_single_event(time() + 5, 'mumbai_prepare_sales_reporting');
    }
}, 12);

/** Project verified capture and refund events independently of fulfillment. */
function mumbai_record_sales_payment_event($raw_payload, $received_at) {
    global $wpdb;
    $payload = is_array($raw_payload) ? $raw_payload : json_decode((string) $raw_payload, true);
    $event = $payload['event'] ?? '';
    $is_refund = $event === 'refund.processed';
    if ($is_refund && ($payload['payload']['payment']['entity']['captured'] ?? null) === false) return true;
    $entity = $payload['payload'][$is_refund ? 'refund' : 'payment']['entity'] ?? [];
    $id = $entity['id'] ?? '';
    $payment_id = $is_refund ? ($entity['payment_id'] ?? '') : $id;
    $amount = filter_var($entity['amount'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
    if (!in_array($event, ['refund.processed', 'payment.captured', 'order.paid'], true) ||
        ($entity['status'] ?? '') !== ($is_refund ? 'processed' : 'captured') ||
        ($entity['currency'] ?? '') !== 'INR' || $amount === false ||
        !is_string($payment_id) || !preg_match('/\Apay_[A-Za-z0-9]{1,60}\z/', $payment_id) ||
        ($is_refund && (!is_string($id) || !preg_match('/\Arfnd_[A-Za-z0-9]{1,59}\z/', $id)))) return true;

    $event_time = filter_var($payload['created_at'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1, 'max_range' => 253402300799]]);
    $occurred_at = $event_time ? gmdate('Y-m-d H:i:s', $event_time) : $received_at;
    if (!$is_refund) {
        $table = $wpdb->prefix . 'mumbai_sales_captures';
        return $wpdb->query($wpdb->prepare(
            "INSERT INTO {$table} (payment_id, amount_paise, occurred_at)
             VALUES (%s, %d, %s) AS incoming
             ON DUPLICATE KEY UPDATE occurred_at = LEAST({$table}.occurred_at, incoming.occurred_at)",
            $payment_id, $amount, $occurred_at
        )) !== false;
    }
    $table = $wpdb->prefix . 'mumbai_sales_refunds';
    return $wpdb->query($wpdb->prepare(
        "INSERT INTO {$table} (refund_id, payment_id, amount_paise, occurred_at)
         VALUES (%s, %s, %d, %s) AS incoming
         ON DUPLICATE KEY UPDATE occurred_at = LEAST({$table}.occurred_at, incoming.occurred_at)",
        $id, $payment_id, $amount, $occurred_at
    )) !== false;
}

function mumbai_sales_payment_backfill() {
    global $wpdb;
    if (!get_option('mumbai_sales_reporting_schema_v1') || get_option('mumbai_sales_payment_backfill_done')) return;
    $lock = $wpdb->prefix . 'mumbai_sales_payment_backfill';
    if ((int) $wpdb->get_var($wpdb->prepare('SELECT GET_LOCK(%s, 0)', $lock)) !== 1) return;
    try {
        $cursor = (string) get_option('mumbai_sales_payment_backfill_cursor', '');
        $events = $wpdb->prefix . 'mumbai_webhook_events';
        $page = $wpdb->get_results($wpdb->prepare(
            "SELECT event_id, created_at,
                    CASE WHEN event_type IN ('refund.processed', 'payment.captured', 'order.paid') AND status <> 'test_archived'
                         THEN raw_payload END AS payment_payload
             FROM {$events} WHERE event_id > %s ORDER BY event_id LIMIT 500",
            $cursor
        ), ARRAY_A);
        if ($wpdb->last_error) return;
        foreach ($page as $row) {
            if ($row['payment_payload'] !== null && !mumbai_record_sales_payment_event($row['payment_payload'], $row['created_at'])) return;
        }
        if (count($page) < 500) {
            update_option('mumbai_sales_payment_backfill_done', 1, false);
        } else {
            update_option('mumbai_sales_payment_backfill_cursor', end($page)['event_id'], false);
        }
    } finally {
        $wpdb->get_var($wpdb->prepare('SELECT RELEASE_LOCK(%s)', $lock));
        if (!get_option('mumbai_sales_payment_backfill_done')) {
            wp_schedule_single_event(time() + 15, 'mumbai_sales_payment_backfill');
        }
    }
}
add_action('mumbai_sales_payment_backfill', 'mumbai_sales_payment_backfill');

function mumbai_get_sales_payment_activity($date_after, $date_before) {
    global $wpdb;
    if (!get_option('mumbai_sales_reporting_schema_v1') || !get_option('mumbai_sales_payment_backfill_done')) return null;
    $intents = $wpdb->prefix . 'mumbai_payment_intents';
    $captures = $wpdb->prefix . 'mumbai_sales_captures';
    $refunds = $wpdb->prefix . 'mumbai_sales_refunds';
    $orders = $wpdb->prefix . 'wc_orders';
    $row = $wpdb->get_row($wpdb->prepare(
        "SELECT
            (SELECT COALESCE(SUM(c.amount_paise), 0) FROM {$captures} c
             WHERE c.occurred_at >= %s AND c.occurred_at < %s)
            + (SELECT COALESCE(SUM(i.captured_amount_paise), 0) FROM {$intents} i
               WHERE i.first_paid_at >= %s AND i.first_paid_at < %s
                 AND i.captured_amount_paise > 0 AND i.rzp_payment_id <> '' AND i.status <> 'test_archived'
                 AND NOT EXISTS (SELECT 1 FROM {$captures} c WHERE c.payment_id = i.rzp_payment_id)) AS captured_paise,
            (SELECT COALESCE(SUM(r.amount_paise), 0) FROM {$refunds} r
             WHERE r.occurred_at >= %s AND r.occurred_at < %s) AS refunded_paise,
            (SELECT COALESCE(SUM(GREATEST(0, CAST(COALESCE(c.amount_paise, i.captured_amount_paise, 0) AS DECIMAL(20,0)) - COALESCE(
                (SELECT SUM(r.amount_paise) FROM {$refunds} r WHERE r.payment_id = o.transaction_id), 0))), 0)
             FROM {$orders} o
             LEFT JOIN {$captures} c ON c.payment_id = o.transaction_id
             LEFT JOIN {$intents} i ON i.rzp_payment_id = o.transaction_id AND i.wc_order_id = o.id
             WHERE o.type = 'shop_order' AND o.status IN ('wc-cancelled', 'cancelled')
               AND o.payment_method = 'razorpay' AND o.currency = 'INR'
               AND o.transaction_id <> '' AND COALESCE(i.status, '') NOT IN ('refunded', 'test_archived')) AS cancelled_balance_paise",
        $date_after, $date_before, $date_after, $date_before, $date_after, $date_before
    ), ARRAY_A);
    return $wpdb->last_error || !$row ? null : array_map('intval', $row);
}

/** Read all parts of the report from the same HPOS snapshot. */
function mumbai_admin_get_analytics_report(WP_REST_Request $request) {
    global $wpdb;
    if ($wpdb->query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY') === false) {
        return new WP_Error('report_query_failed', 'Sales reporting is temporarily unavailable.', ['status' => 503]);
    }
    try {
        return mumbai_build_analytics_report($request);
    } finally {
        $wpdb->query('ROLLBACK');
    }
}

function mumbai_build_analytics_report(WP_REST_Request $request) {
    global $wpdb;
    $reporting_source = mumbai_reporting_orders_source(true);
    if (!mumbai_require_reporting_hpos()) return new WP_Error('hpos_required', 'Enable authoritative HPOS storage for reports.', ['status' => 503]);

    $table_orders = $wpdb->prefix . 'wc_orders';
    if ($wpdb->get_var($wpdb->prepare('SHOW TABLES LIKE %s', $table_orders)) !== $table_orders) {
        return new WP_Error('hpos_unavailable', 'WooCommerce HPOS orders table is unavailable.', ['status' => 503]);
    }

    $date_after = sanitize_text_field($request->get_param('date_after') ?? '');
    $date_before = sanitize_text_field($request->get_param('date_before') ?? '');
    $product_id = absint($request->get_param('product_id') ?? 0);
    $start = strtotime($date_after);
    $end = strtotime($date_before);
    if ($start === false || $end === false || $start >= $end || $end - $start > 366 * 86400) {
        return new WP_Error('invalid_date_range', 'A valid start and end date are required.', ['status' => 400]);
    }
    $date_after = gmdate('Y-m-d H:i:s', $start);
    $date_before = gmdate('Y-m-d H:i:s', $end);
    $valid_status = "o.currency = 'INR' AND o.status IN ('wc-processing', 'wc-completed', 'processing', 'completed')";

    $daily_rows = $wpdb->get_results($wpdb->prepare(
        "SELECT DATE(DATE_ADD(o.date_created_gmt, INTERVAL 330 MINUTE)) AS report_date,
                COUNT(DISTINCT o.id) AS orders_count,
                ROUND(SUM(o.total_amount) * 100) AS revenue_paise,
                ROUND(SUM(CASE WHEN o.status IN ('wc-completed', 'completed') THEN o.total_amount ELSE 0 END) * 100) AS completed_paise
         FROM {$reporting_source} o
         WHERE o.date_created_gmt >= %s AND o.date_created_gmt < %s
           AND {$valid_status}
         GROUP BY report_date
         ORDER BY report_date ASC",
        $date_after,
        $date_before
    ), ARRAY_A);
    if ($wpdb->last_error) return new WP_Error("report_query_failed", "Reporting is temporarily unavailable. Check the server logs.", ["status" => 503]);

    $table_items = $wpdb->prefix . 'woocommerce_order_items';
    $table_itemmeta = $wpdb->prefix . 'woocommerce_order_itemmeta';
    $products = [];
    $product_clause = '';
    $product_args = [$date_after, $date_before];
    if ($product_id > 0) {
        $product_clause = ' AND CAST(product_meta.meta_value AS UNSIGNED) = %d';
        $product_args[] = $product_id;
    }
    $product_rows = $wpdb->get_results($wpdb->prepare(
        "WITH eligible_lines AS (
            SELECT li.order_item_id, li.order_id, li.order_item_name,
                   CAST(MAX(product_meta.meta_value) AS UNSIGNED) AS product_id
            FROM {$table_orders} o
            JOIN {$table_items} li ON li.order_id = o.id AND li.order_item_type = 'line_item'
            JOIN {$table_itemmeta} product_meta ON product_meta.order_item_id = li.order_item_id AND product_meta.meta_key = '_product_id'
            WHERE o.type = 'shop_order' AND {$valid_status}
              AND o.date_created_gmt >= %s AND o.date_created_gmt < %s{$product_clause}
            GROUP BY li.order_item_id, li.order_id, li.order_item_name
        ), line_amounts AS (
            SELECT l.order_item_id,
                   MAX(CASE WHEN m.meta_key = '_qty' THEN CAST(m.meta_value AS DECIMAL(20,6)) END) AS qty,
                   MAX(CASE WHEN m.meta_key = '_line_total' THEN CAST(m.meta_value AS DECIMAL(20,6)) END) AS amount
            FROM eligible_lines l JOIN {$table_itemmeta} m ON m.order_item_id = l.order_item_id
            WHERE m.meta_key IN ('_qty', '_line_total')
            GROUP BY l.order_item_id
        ), line_refunds AS (
            SELECT l.order_item_id,
                   SUM(CASE WHEN m.meta_key = '_qty' THEN ABS(CAST(m.meta_value AS DECIMAL(20,6))) ELSE 0 END) AS qty,
                   SUM(CASE WHEN m.meta_key = '_line_total' THEN ABS(CAST(m.meta_value AS DECIMAL(20,6))) ELSE 0 END) AS amount
            FROM eligible_lines l
            STRAIGHT_JOIN {$table_orders} refund ON refund.parent_order_id = l.order_id AND refund.type = 'shop_order_refund'
            STRAIGHT_JOIN {$table_items} li ON li.order_id = refund.id AND li.order_item_type = 'line_item'
            STRAIGHT_JOIN {$table_itemmeta} reference ON reference.order_item_id = li.order_item_id
                AND reference.meta_key = '_refunded_item_id' AND reference.meta_value = CAST(l.order_item_id AS CHAR)
            STRAIGHT_JOIN {$table_itemmeta} m ON m.order_item_id = li.order_item_id AND m.meta_key IN ('_qty', '_line_total')
            GROUP BY l.order_item_id
        ), products AS (
            SELECT l.product_id, l.order_item_name AS product_name,
                   COUNT(DISTINCT l.order_id) AS orders_count,
                   SUM(GREATEST(0, COALESCE(a.qty, 0) - COALESCE(r.qty, 0))) AS units_sold,
                   SUM(GREATEST(0, COALESCE(a.amount, 0) - COALESCE(r.amount, 0))) AS product_revenue
            FROM eligible_lines l
            LEFT JOIN line_amounts a ON a.order_item_id = l.order_item_id
            LEFT JOIN line_refunds r ON r.order_item_id = l.order_item_id
            GROUP BY l.product_id, l.order_item_name
        )
        SELECT products.*, SUM(units_sold) OVER () AS total_units, COUNT(*) OVER () AS total_entries
        FROM products ORDER BY product_revenue DESC, units_sold DESC, product_id, product_name
        LIMIT 100",
        ...$product_args
    ), ARRAY_A);
    if ($wpdb->last_error) return new WP_Error('report_query_failed', 'Product sales reporting is temporarily unavailable.', ['status' => 503]);

    foreach ($product_rows ?: [] as $row) {
        $products[] = [
            'id'       => (int) $row['product_id'],
            'name'     => (string) $row['product_name'],
            'orders'   => (int) $row['orders_count'],
            'quantity' => (float) $row['units_sold'],
            'revenue'  => round((float) $row['product_revenue'], 2),
        ];
    }
    $orders_count = 0;
    $revenue_paise = 0;
    $completed_paise = 0;
    foreach ($daily_rows as $row) {
        $orders_count += (int) $row['orders_count'];
        $revenue_paise += (int) $row['revenue_paise'];
        $completed_paise += (int) $row['completed_paise'];
    }
    return rest_ensure_response([
        'success' => true,
        'data'    => [
            'date_from' => gmdate('Y-m-d', $start + 19800),
            'date_to'   => gmdate('Y-m-d', $end + 19800 - 1),
            'summary'   => [
                'orders'            => $orders_count,
                'revenue'           => $revenue_paise / 100,
                'completed_revenue' => $completed_paise / 100,
                'average_order'     => $orders_count ? round($revenue_paise / $orders_count) / 100 : 0,
                'product_units'     => (float) ($product_rows[0]['total_units'] ?? 0),
                'product_entries'   => (int) ($product_rows[0]['total_entries'] ?? 0),
            ],
            'daily'    => array_map(static function ($row) {
                return [
                    'date'    => $row['report_date'],
                    'orders'  => (int) $row['orders_count'],
                    'revenue' => (int) $row['revenue_paise'] / 100,
                ];
            }, $daily_rows ?: []),
            'products' => $products,
            'payment_activity' => mumbai_get_sales_payment_activity($date_after, $date_before),
        ],
    ]);
}

/**
 * Normalize and persist the delivery location assigned to a WooCommerce order.
 * This makes location filters database-side and paginatable instead of requiring
 * the Node API to scan a bounded number of recent orders.
 */
function mumbai_get_order_delivery_location_key($order) {
    if (!($order instanceof WC_Order)) {
        return 'unassigned';
    }

    $shipping_city = (string) $order->get_shipping_city();
    $billing_city = (string) $order->get_billing_city();
    $raw_city = strtolower(trim($shipping_city !== '' ? $shipping_city : $billing_city));

    if ($raw_city !== '') {
        if (strpos($raw_city, 'vasai') !== false) {
            if (strpos($raw_city, 'east') !== false || strpos($raw_city, '(e)') !== false || strpos($raw_city, '-east') !== false) {
                return 'vasai-east';
            }
            if (strpos($raw_city, 'west') !== false || strpos($raw_city, '(w)') !== false || strpos($raw_city, '-west') !== false) {
                return 'vasai-west';
            }
        }
        if (strpos($raw_city, 'nalasopara') !== false || strpos($raw_city, 'nallasopara') !== false || strpos($raw_city, 'sopara') !== false) {
            if (strpos($raw_city, 'east') !== false || strpos($raw_city, '(e)') !== false || strpos($raw_city, '-east') !== false) {
                return 'nalasopara-east';
            }
            if (strpos($raw_city, 'west') !== false || strpos($raw_city, '(w)') !== false || strpos($raw_city, '-west') !== false) {
                return 'nalasopara-west';
            }
        }
    }

    $shipping_postcode = (string) $order->get_shipping_postcode();
    $billing_postcode = (string) $order->get_billing_postcode();
    $raw_postcode = preg_replace('/\\D/', '', $shipping_postcode !== '' ? $shipping_postcode : $billing_postcode);
    $postcode_locations = [
        '401201' => 'vasai-west',
        '401202' => 'vasai-east',
        '401208' => 'vasai-east',
        '401203' => 'nalasopara-west',
        '401209' => 'nalasopara-east',
    ];
    if (isset($postcode_locations[$raw_postcode])) {
        return $postcode_locations[$raw_postcode];
    }

    $combined_address = strtolower(implode(' ', array_filter([
        $order->get_shipping_address_1(),
        $order->get_shipping_address_2(),
        $order->get_billing_address_1(),
        $order->get_billing_address_2(),
    ])));
    $address_rules = [
        'vasai-east' => ['evershine', 'navghar'],
        'vasai-west' => ['chulna', 'babola', 'ambadi', 'vasai station west', 'vasai (w)', 'vasai west'],
        'nalasopara-east' => ['achole', 'moregaon', 'central park nalasopara', 'nalasopara (e)', 'nallasopara (e)', 'nalasopara east', 'nallasopara east'],
        'nalasopara-west' => ['patankar park', 'sopara west', 'nalasopara (w)', 'nallasopara (w)', 'nalasopara west', 'nallasopara west'],
    ];
    foreach ($address_rules as $location_key => $keywords) {
        foreach ($keywords as $keyword) {
            if (strpos($combined_address, $keyword) !== false) {
                return $location_key;
            }
        }
    }

    return 'unassigned';
}

function mumbai_sync_order_delivery_location($order, $data_store = null) {
    static $syncing = false;
    if ($syncing || !($order instanceof WC_Order)) {
        return;
    }

    $location_key = mumbai_get_order_delivery_location_key($order);
    if ($order->get_meta('_mumbai_delivery_location_key', true) === $location_key) {
        return;
    }

    $syncing = true;
    $order->update_meta_data('_mumbai_delivery_location_key', $location_key);
    $order->save_meta_data();
    $syncing = false;
}
add_action('woocommerce_after_order_object_save', 'mumbai_sync_order_delivery_location', 20, 2);

/** Batch old orders into location metadata so the indexed filter covers history. */
function mumbai_schedule_order_location_backfill() {
    if (get_option('mumbai_order_location_backfill_complete') || wp_next_scheduled('mumbai_order_location_backfill_batch')) {
        return;
    }
    wp_schedule_single_event(time() + 10, 'mumbai_order_location_backfill_batch');
}
add_action('init', 'mumbai_schedule_order_location_backfill', 30);

function mumbai_order_location_backfill_batch() {
    if (!function_exists('wc_get_orders') || !class_exists('Automattic\\WooCommerce\\Utilities\\OrderUtil') ||
        !Automattic\WooCommerce\Utilities\OrderUtil::custom_orders_table_usage_is_enabled()) {
        return;
    }

    $batch_size = 250;
    $orders = wc_get_orders([
        'type'       => 'shop_order',
        'limit'      => $batch_size,
        'page'       => 1,
        'paginate'   => false,
        'orderby'    => 'id',
        'order'      => 'ASC',
        'return'     => 'objects',
        'meta_query' => [[
            'key'     => '_mumbai_delivery_location_key',
            'compare' => 'NOT EXISTS',
        ]],
    ]);

    foreach ($orders as $order) {
        mumbai_sync_order_delivery_location($order);
    }

    if (count($orders) >= $batch_size) {
        wp_schedule_single_event(time() + 15, 'mumbai_order_location_backfill_batch');
        return;
    }

    update_option('mumbai_order_location_backfill_complete', 1, false);
}
add_action('mumbai_order_location_backfill_batch', 'mumbai_order_location_backfill_batch');

/**
 * Return exact operational queue counts without loading a capped page of order
 * objects into Node. HPOS and the delivery-status meta index remain authoritative.
 */
function mumbai_employee_get_order_summary() {
    global $wpdb;

    if (!mumbai_require_reporting_hpos()) {
        return new WP_Error('hpos_required', 'Operational order counts require WooCommerce HPOS.', ['status' => 503]);
    }

    $table_orders = $wpdb->prefix . 'wc_orders';
    $table_meta = $wpdb->prefix . 'wc_orders_meta';
    if ($wpdb->get_var($wpdb->prepare('SHOW TABLES LIKE %s', $table_meta)) !== $table_meta) {
        return new WP_Error('order_summary_unavailable', 'Operational order counts are unavailable.', ['status' => 503]);
    }

    $rows = $wpdb->get_results(
        "SELECT LOWER(TRIM(COALESCE(NULLIF(dm.meta_value, ''), REPLACE(o.status, 'wc-', '')))) AS effective_status,
                COUNT(o.id) AS order_count
         FROM {$table_orders} o
         LEFT JOIN (
             SELECT m.order_id, MAX(m.meta_value) AS meta_value
             FROM {$table_meta} m
             INNER JOIN {$table_orders} active_order ON active_order.id = m.order_id
             WHERE m.meta_key = '_delivery_status' AND active_order.type = 'shop_order'
               AND active_order.status IN ('wc-pending', 'wc-processing', 'wc-on-hold', 'pending', 'processing', 'on-hold')
             GROUP BY m.order_id
         ) dm ON dm.order_id = o.id
         WHERE o.type = 'shop_order'
           AND o.status IN ('wc-pending', 'wc-processing', 'wc-on-hold', 'pending', 'processing', 'on-hold')
         GROUP BY effective_status",
        ARRAY_A
    );

    if ($wpdb->last_error) {
        mumbai_log('Employee order summary query failed: ' . $wpdb->last_error);
        return new WP_Error('order_summary_unavailable', 'Operational order counts are unavailable.', ['status' => 503]);
    }

    $counts = [
        'processing'       => 0,
        'packed'           => 0,
        'out-for-delivery' => 0,
        'dispatched'       => 0,
    ];
    foreach (($rows ?: []) as $row) {
        $status = sanitize_key((string) ($row['effective_status'] ?? ''));
        if (array_key_exists($status, $counts)) {
            $counts[$status] += (int) ($row['order_count'] ?? 0);
        }
    }

    return rest_ensure_response([
        'success' => true,
        'counts'  => $counts,
        'active'  => array_sum($counts),
    ]);
}

/**
 * Parse and normalize packing alarm cursor.
 * Supports:
 *  - Compound token "<isoDate>_<id>" (e.g. "2026-11-07T12:00:00.000Z_502" or "2026-11-07 12:00:00_502")
 *  - Separate cursor_date and cursor_id params
 * Normalizes timezone-less GMT strings to canonical UTC.
 * Rejects malformed or incomplete cursors with WP_Error(400).
 *
 * @param string $raw_cursor
 * @param string $cursor_date_param
 * @param int|string $cursor_id_param
 * @return array|null|WP_Error Array with ['date_gmt', 'id', 'timestamp'], null if no cursor provided, or WP_Error on malformed.
 */
function mumbai_parse_packing_alarm_cursor($raw_cursor = '', $cursor_date_param = '', $cursor_id_param = null) {
    $raw_cursor = is_string($raw_cursor) ? trim($raw_cursor) : '';
    $cursor_date_param = is_string($cursor_date_param) ? trim($cursor_date_param) : '';

    $date_str = '';
    $id = 0;

    // Check if cursor_id was explicitly supplied
    $has_id_param = ($cursor_id_param !== null && $cursor_id_param !== '');
    if ($has_id_param) {
        // Reject explicitly supplied zero before casting or date checking
        if ($cursor_id_param === 0 || $cursor_id_param === '0' || (is_string($cursor_id_param) && trim($cursor_id_param) === '0')) {
            return new WP_Error('invalid_cursor', 'Cursor order ID must be a positive integer.', ['status' => 400]);
        }
    }

    if ($raw_cursor !== '') {
        $last_us = strrpos($raw_cursor, '_');
        if ($last_us === false) {
            return new WP_Error('invalid_cursor', 'Malformed packing alarm cursor token.', ['status' => 400]);
        }
        $date_str = trim(substr($raw_cursor, 0, $last_us));
        $id_str = trim(substr($raw_cursor, $last_us + 1));
        // Strictly validate original ID before conversion: must be a positive integer without signs or decimals, and within integer range (not clamped)
        if (!preg_match('/^[1-9]\d*$/', $id_str) || filter_var($id_str, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]) === false) {
            return new WP_Error('invalid_cursor', 'Cursor order ID must be a positive integer within valid range.', ['status' => 400]);
        }
        $id = (int) $id_str;
    } elseif ($cursor_date_param !== '' || $has_id_param) {
        if ($cursor_date_param === '') {
            return new WP_Error('invalid_cursor', 'Cursor date and positive cursor ID are both required.', ['status' => 400]);
        }
        if (!$has_id_param) {
            return new WP_Error('invalid_cursor', 'Cursor date and positive cursor ID are both required.', ['status' => 400]);
        }
        // Strictly validate original ID parameter before conversion and reject out-of-range IDs before casting
        $is_valid_id = false;
        if (is_int($cursor_id_param) && $cursor_id_param > 0) {
            $is_valid_id = true;
            $id = $cursor_id_param;
        } elseif (is_string($cursor_id_param)) {
            $trimmed_id = trim($cursor_id_param);
            if (preg_match('/^[1-9]\d*$/', $trimmed_id) && filter_var($trimmed_id, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]) !== false) {
                $is_valid_id = true;
                $id = (int) $trimmed_id;
            }
        }
        if (!$is_valid_id) {
            return new WP_Error('invalid_cursor', 'Cursor order ID must be a positive integer within valid range.', ['status' => 400]);
        }
        $date_str = $cursor_date_param;
    } else {
        // No cursor parameters supplied: initial page
        return null;
    }

    if ($date_str === '') {
        return new WP_Error('invalid_cursor', 'Cursor date string is missing.', ['status' => 400]);
    }

    // Strictly validate date and timestamp format before conversion
    if (!preg_match('/^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?)?(?:(Z)|([+-])(\d{2}):?(\d{2}))?$/i', $date_str, $m)) {
        return new WP_Error('invalid_cursor', 'Invalid cursor date format.', ['status' => 400]);
    }

    $year = (int) $m[1];
    $month = (int) $m[2];
    $day = (int) $m[3];

    // Calendar validation: reject invalid calendar dates such as Feb 31, April 31, etc.
    if (!checkdate($month, $day, $year)) {
        return new WP_Error('invalid_cursor', 'Invalid calendar date in cursor.', ['status' => 400]);
    }

    // Time components validation
    if (isset($m[4]) && $m[4] !== '') {
        $hour = (int) $m[4];
        $min = (int) $m[5];
        $sec = (int) $m[6];
        if ($hour > 23 || $min > 59 || $sec > 59) {
            return new WP_Error('invalid_cursor', 'Invalid time components in cursor date.', ['status' => 400]);
        }
    }

    // Timezone offset validation
    if (isset($m[9]) && $m[9] !== '') {
        $tz_hour = (int) $m[9];
        $tz_min = (int) $m[10];
        if ($tz_hour > 23 || $tz_min > 59) {
            return new WP_Error('invalid_cursor', 'Invalid timezone offset in cursor date.', ['status' => 400]);
        }
    }

    // Normalize timezone-less WooCommerce GMT values to UTC
    $parse_str = $date_str;
    if (!preg_match('/(?:Z|[+-]\d{2}:?\d{2})$/i', $parse_str)) {
        $parse_str .= 'Z';
    }

    try {
        $dt = new DateTimeImmutable($parse_str, new DateTimeZone('UTC'));
        $dt_utc = $dt->setTimezone(new DateTimeZone('UTC'));
        $date_gmt = $dt_utc->format('Y-m-d H:i:s');
        $ts = $dt_utc->getTimestamp();
    } catch (Exception $e) {
        return new WP_Error('invalid_cursor', 'Invalid cursor date timestamp.', ['status' => 400]);
    }

    return [
        'date_gmt'  => $date_gmt,
        'id'        => $id,
        'timestamp' => $ts,
    ];
}

/**
 * Apply packing alarm storage-layer clauses (HPOS or legacy posts) before LIMIT.
 * Sorts by created_gmt DESC, order_id DESC on both initial and continuation pages.
 * When cursor is present, appends:
 * created_gmt < cursor_date OR (created_gmt = cursor_date AND order_id < cursor_id)
 */
function mumbai_apply_packing_alarm_clauses(&$clauses, $cursor, $storage_type = 'hpos') {
    global $wpdb;

    if ($storage_type === 'hpos') {
        $table_orders = $wpdb->prefix . 'wc_orders';
        $clauses['orderby'] = "{$table_orders}.date_created_gmt DESC, {$table_orders}.id DESC";
        if (is_array($cursor) && !empty($cursor['date_gmt']) && !empty($cursor['id'])) {
            $clauses['where'] .= $wpdb->prepare(
                " AND ({$table_orders}.date_created_gmt < %s OR ({$table_orders}.date_created_gmt = %s AND {$table_orders}.id < %d))",
                $cursor['date_gmt'],
                $cursor['date_gmt'],
                $cursor['id']
            );
        }
    } else {
        $posts_table = $wpdb->posts;
        $clauses['orderby'] = "{$posts_table}.post_date_gmt DESC, {$posts_table}.ID DESC";
        if (is_array($cursor) && !empty($cursor['date_gmt']) && !empty($cursor['id'])) {
            $clauses['where'] .= $wpdb->prepare(
                " AND ({$posts_table}.post_date_gmt < %s OR ({$posts_table}.post_date_gmt = %s AND {$posts_table}.ID < %d))",
                $cursor['date_gmt'],
                $cursor['date_gmt'],
                $cursor['id']
            );
        }
    }
}

/**
 * Hook into WooCommerce REST Orders query preparation.
 * Applies keyset tuple tie-breaking predicate and sort strictly for:
 *  - exact GET /wc/v3/orders collection requests
 *  - explicit Mumbai alarm mode: mode=packing_alarms
 *  - authenticated with valid internal server key
 * Removes any cursor-derived native before filter.
 * Rejects malformed/incomplete cursors in internal alarm mode.
 * Returns X-Mumbai-Keyset-Capability: v1 via rest_post_dispatch when sort & predicate applied.
 */
add_filter('woocommerce_rest_orders_prepare_object_query', 'mumbai_wc_rest_prepare_alarm_query', 10, 2);

function mumbai_wc_rest_prepare_alarm_query($args, $request) {
    if (!($request instanceof WP_REST_Request)) {
        return $args;
    }

    // 1. Only exact GET /wc/v3/orders collection request
    if ($request->get_method() !== 'GET') {
        return $args;
    }
    $route = (string) $request->get_route();
    if ($route !== '/wc/v3/orders') {
        return $args;
    }

    // 2. Explicit Mumbai alarm mode
    $mode = sanitize_key((string) $request->get_param('mode'));
    if ($mode !== 'packing_alarms') {
        return $args;
    }

    // 3. Valid existing internal server key
    if (!mumbai_has_internal_key_configured()) {
        return $args;
    }
    $api_key = $request->get_header('X-Mumbai-Internal-Key');
    if (!$api_key || !mumbai_is_valid_internal_key($api_key)) {
        return $args;
    }

    // 4. Parse cursor and reject malformed/incomplete cursors in internal alarm mode
    $raw_cursor = (string) ($request->get_param('cursor') ?: '');
    $cursor_date_param = (string) ($request->get_param('cursor_date') ?: '');
    $cursor_id_param = $request->get_param('cursor_id');

    $cursor = mumbai_parse_packing_alarm_cursor($raw_cursor, $cursor_date_param, $cursor_id_param);
    if (is_wp_error($cursor)) {
        // WC_REST_CRUD_Controller::get_items:
        // if ( is_wp_error( current( $query_args ) ) ) return current( $query_args );
        return [$cursor];
    }

    // 5. Remove cursor-derived native before filter so it cannot exclude same-second rows ahead of tuple predicate
    if (isset($args['date_query']) && is_array($args['date_query'])) {
        $filtered_date_query = [];
        foreach ($args['date_query'] as $k => $clause) {
            if (is_array($clause)) {
                if (isset($clause['before'])) {
                    continue;
                }
            }
            $filtered_date_query[$k] = $clause;
        }
        $args['date_query'] = $filtered_date_query;
    }
    unset($args['before']);

    if ($cursor) {
        $args['paged'] = 1;
    }

    // 6. Mark query with unique token
    $token = 'mumbai_alarm_' . wp_generate_password(16, false);
    $args['mumbai_alarm_token'] = $token;

    // Track state for capability signal
    $context = [
        'cursor'             => $cursor,
        'sort_applied'       => false,
        'predicate_applied'  => false,
        'token'              => $token,
    ];

    $hpos_filter = function ($clauses, $query, $query_args = []) use ($token, &$context) {
        $is_match = false;
        if (is_object($query) && method_exists($query, 'get') && $query->get('mumbai_alarm_token') === $token) {
            $is_match = true;
        } elseif (isset($query_args['mumbai_alarm_token']) && $query_args['mumbai_alarm_token'] === $token) {
            $is_match = true;
        }
        if ($is_match) {
            mumbai_apply_packing_alarm_clauses($clauses, $context['cursor'], 'hpos');
            $context['sort_applied'] = true;
            if ($context['cursor'] !== null) {
                $context['predicate_applied'] = true;
            }
        }
        return $clauses;
    };
    add_filter('woocommerce_orders_table_query_clauses', $hpos_filter, 10, 3);

    $posts_filter = function ($clauses, $wp_query) use ($token, &$context) {
        if (is_object($wp_query) && method_exists($wp_query, 'get') && $wp_query->get('mumbai_alarm_token') === $token) {
            mumbai_apply_packing_alarm_clauses($clauses, $context['cursor'], 'legacy');
            $context['sort_applied'] = true;
            if ($context['cursor'] !== null) {
                $context['predicate_applied'] = true;
            }
        }
        return $clauses;
    };
    add_filter('posts_clauses', $posts_filter, 10, 2);

    // Attach rest_post_dispatch hook to return explicit versioned capability signal and cleanup
    $dispatch_filter = null;
    $dispatch_filter = function ($response, $server, $disp_request) use ($token, &$context, $hpos_filter, $posts_filter, &$dispatch_filter) {
        remove_filter('woocommerce_orders_table_query_clauses', $hpos_filter, 10);
        remove_filter('posts_clauses', $posts_filter, 10);
        remove_filter('rest_post_dispatch', $dispatch_filter, 10);

        $keyset_verified = $context['sort_applied'] && ($context['cursor'] === null || $context['predicate_applied']);
        if ($keyset_verified) {
            if ($response instanceof WP_REST_Response) {
                $response->header('X-Mumbai-Keyset-Capability', 'v1');
            }
        }
        return $response;
    };
    add_filter('rest_post_dispatch', $dispatch_filter, 10, 3);

    return $args;
}

/**
 * List orders for employee panel with delivery status resolution and cursor pagination.
 * This internal endpoint requires HPOS for supported query semantics.
 */
function mumbai_employee_get_orders(WP_REST_Request $request) {
    if (!function_exists('wc_get_orders') || !class_exists('Automattic\\WooCommerce\\Utilities\\OrderUtil') || !class_exists('WC_REST_Orders_Controller')) {
        return new WP_Error('woocommerce_unavailable', 'WooCommerce order querying is unavailable.', ['status' => 503]);
    }

    if (!Automattic\WooCommerce\Utilities\OrderUtil::custom_orders_table_usage_is_enabled()) {
        return new WP_Error('hpos_required', 'Server-side delivery-status filtering requires WooCommerce HPOS.', ['status' => 501]);
    }
    if (defined('WC_VERSION') && version_compare(WC_VERSION, '8.2', '<')) {
        return new WP_Error('hpos_required', 'Server-side delivery-status filtering requires WooCommerce 8.2 or newer.', ['status' => 501]);
    }

    $status = sanitize_key((string) $request->get_param('status'));
    $location = sanitize_key((string) $request->get_param('location'));
    $page = max(1, absint($request->get_param('page') ?: 1));
    $limit = min(100, max(1, absint($request->get_param('per_page') ?: 20)));

    $allowed_locations = ['vasai-east', 'vasai-west', 'nalasopara-east', 'nalasopara-west', 'unassigned'];
    if ($location !== '' && $location !== 'all' && !in_array($location, $allowed_locations, true)) {
        return new WP_Error('invalid_order_location', 'Unsupported delivery location.', ['status' => 400]);
    }

    if ($location !== '' && $location !== 'all' && !get_option('mumbai_order_location_backfill_complete')) {
        return new WP_Error('order_location_indexing', 'Order locations are being indexed. Please retry shortly.', ['status' => 503]);
    }

    $args = [
        'type'     => 'shop_order',
        'limit'    => $limit,
        'paged'    => $page,
        'paginate' => true,
        'orderby'  => 'date',
        'order'    => 'DESC',
    ];

    $order_param = strtoupper((string) $request->get_param('order'));
    if (in_array($order_param, ['ASC', 'DESC'], true)) {
        $args['order'] = $order_param;
    }

    $active_statuses = ['pending', 'processing', 'on-hold', 'packed', 'out-for-delivery', 'dispatched'];
    $operational_wc_statuses = ['pending', 'processing', 'on-hold'];

    if ($status === 'active') {
        $args['status'] = $operational_wc_statuses;
        $args['meta_query'] = [
            'relation' => 'OR',
            ['key' => '_delivery_status', 'value' => $active_statuses, 'compare' => 'IN'],
            ['key' => '_delivery_status', 'compare' => 'NOT EXISTS'],
            ['key' => '_delivery_status', 'value' => '', 'compare' => '='],
        ];
    } elseif ($status === 'processing') {
        $args['status'] = ['processing'];
        $args['meta_query'] = [
            'relation' => 'OR',
            ['key' => '_delivery_status', 'value' => 'processing', 'compare' => '='],
            ['key' => '_delivery_status', 'compare' => 'NOT EXISTS'],
            ['key' => '_delivery_status', 'value' => '', 'compare' => '='],
        ];
    } elseif (in_array($status, ['packed', 'out-for-delivery', 'dispatched'], true)) {
        $args['status'] = $operational_wc_statuses;
        $args['meta_query'] = [[
            'key'     => '_delivery_status',
            'value'   => in_array($status, ['out-for-delivery', 'dispatched'], true) ? ['out-for-delivery', 'dispatched'] : $status,
            'compare' => in_array($status, ['out-for-delivery', 'dispatched'], true) ? 'IN' : '=',
        ]];
    } elseif ($status && $status !== 'all') {
        $allowed_statuses = array_map(static function ($wc_status) {
            return str_replace('wc-', '', $wc_status);
        }, array_keys(wc_get_order_statuses()));
        if (!in_array($status, $allowed_statuses, true)) {
            return new WP_Error('invalid_order_status', 'Unsupported order status.', ['status' => 400]);
        }
        $args['status'] = [$status];
    }

    if ($location !== '' && $location !== 'all') {
        $existing_meta_query = $args['meta_query'] ?? [];
        $args['meta_query'] = [
            'relation' => 'AND',
            [
                'key'     => '_mumbai_delivery_location_key',
                'value'   => $location,
                'compare' => '=',
            ],
        ];
        if (!empty($existing_meta_query)) {
            $args['meta_query'][] = $existing_meta_query;
        }
    }

    // Scope alarm discovery queries (when mode === 'packing_alarms' or cursor is present)
    $mode = sanitize_key((string) $request->get_param('mode'));
    $raw_cursor = (string) ($request->get_param('cursor') ?: '');
    $cursor_date_param = (string) ($request->get_param('cursor_date') ?: '');
    $cursor_id_param = $request->get_param('cursor_id');

    $is_alarm_query = ($mode === 'packing_alarms' || !empty($raw_cursor) || !empty($cursor_date_param) || ($cursor_id_param !== null && $cursor_id_param !== ''));

    $cursor = null;
    if ($is_alarm_query) {
        $cursor = mumbai_parse_packing_alarm_cursor($raw_cursor, $cursor_date_param, $cursor_id_param);
        if (is_wp_error($cursor)) {
            return $cursor;
        }
    }

    $date_query = [];
    $after = $request->get_param('after');
    $before = $request->get_param('before');
    $date_basis = sanitize_key((string) $request->get_param('date_basis')) ?: 'created';
    if (!in_array($date_basis, ['created', 'completed'], true) || ($date_basis === 'completed' && ($status !== 'completed' || $is_alarm_query))) {
        return new WP_Error('invalid_date_basis', 'Unsupported order date filter.', ['status' => 400]);
    }
    $date_column = $date_basis === 'completed' ? 'date_completed_gmt' : 'date_created_gmt';
    if ($after && ($timestamp = strtotime($after)) !== false) {
        $date_query[] = ['column' => $date_column, 'after' => gmdate('Y-m-d H:i:s', $timestamp), 'inclusive' => true];
    }
    // Only apply loose before filter when not performing a strict tie-breaking cursor query
    if (!$is_alarm_query && $before && ($timestamp = strtotime($before)) !== false) {
        $date_query[] = ['column' => $date_column, 'before' => gmdate('Y-m-d H:i:s', $timestamp), 'inclusive' => true];
    }
    if (!empty($date_query)) {
        $args['date_query'] = array_merge(['relation' => 'AND'], $date_query);
    }

    $search = sanitize_text_field((string) $request->get_param('search'));
    if ($search !== '') {
        $args['s'] = $search;
    }

    global $wpdb;
    $table_orders = $wpdb->prefix . 'wc_orders';

    $alarm_clause_filter = null;
    $alarm_post_filter = null;
    $applied_sort = false;
    $applied_predicate = false;

    if ($is_alarm_query) {
        // Enforce stable keyset pagination: UTC creation time descending, then order ID descending
        if ($cursor) {
            $args['paged'] = 1;
        }

        // Scope query with a unique token so unrelated queries cannot be changed or set the capability flag
        $token = 'mumbai_alarm_' . wp_generate_password(16, false);
        $args['mumbai_alarm_token'] = $token;

        $alarm_clause_filter = function ($clauses, $query = null, $query_args = []) use ($token, $cursor, &$applied_sort, &$applied_predicate) {
            $is_match = false;
            if (is_object($query) && method_exists($query, 'get') && $query->get('mumbai_alarm_token') === $token) {
                $is_match = true;
            } elseif (isset($query_args['mumbai_alarm_token']) && $query_args['mumbai_alarm_token'] === $token) {
                $is_match = true;
            }
            if ($is_match) {
                mumbai_apply_packing_alarm_clauses($clauses, $cursor, 'hpos');
                $applied_sort = true;
                if ($cursor !== null) {
                    $applied_predicate = true;
                }
            }
            return $clauses;
        };
        add_filter('woocommerce_orders_table_query_clauses', $alarm_clause_filter, 10, 3);

        $alarm_post_filter = function ($clauses, $wp_query = null) use ($token, $cursor, &$applied_sort, &$applied_predicate) {
            if (is_object($wp_query) && method_exists($wp_query, 'get') && $wp_query->get('mumbai_alarm_token') === $token) {
                mumbai_apply_packing_alarm_clauses($clauses, $cursor, 'legacy');
                $applied_sort = true;
                if ($cursor !== null) {
                    $applied_predicate = true;
                }
            }
            return $clauses;
        };
        add_filter('posts_clauses', $alarm_post_filter, 10, 2);
    }

    try {
        $result = wc_get_orders($args);
        // Unhook immediately after order fetch before response serialization
        if ($alarm_clause_filter) {
            remove_filter('woocommerce_orders_table_query_clauses', $alarm_clause_filter, 10);
            $alarm_clause_filter = null;
        }
        if ($alarm_post_filter) {
            remove_filter('posts_clauses', $alarm_post_filter, 10);
            $alarm_post_filter = null;
        }

        $orders = [];
        $controller = new WC_REST_Orders_Controller();
        $wc_request = new WP_REST_Request('GET');
        $wc_request->set_param('context', 'view');
        foreach (($result->orders ?? []) as $order) {
            if ($is_alarm_query) {
                $created = $order->get_date_created();
                $paid = $order->get_date_paid();
                $orders[] = [
                    'id' => $order->get_id(),
                    'status' => $order->get_status(),
                    'date_created_gmt' => $created ? gmdate('Y-m-d\TH:i:s', $created->getTimestamp()) : null,
                    'date_paid' => $paid ? gmdate('Y-m-d\TH:i:s', $paid->getTimestamp()) : null,
                    'payment_method' => $order->get_payment_method(),
                    'payment_method_title' => $order->get_payment_method_title(),
                    'transaction_id' => $order->get_transaction_id(),
                    'meta_data' => [
                        ['key' => '_delivery_status', 'value' => $order->get_meta('_delivery_status', true)],
                        ['key' => '_payment_verified_at', 'value' => $order->get_meta('_payment_verified_at', true)],
                    ],
                ];
                continue;
            }
            $prepared = $controller->prepare_object_for_response($order, $wc_request);
            if (!is_wp_error($prepared)) {
                $order_data = $prepared->get_data();
                $orders[] = array_intersect_key($order_data, array_flip([
                    'id', 'number', 'status', 'total', 'date_created', 'date_created_gmt',
                    'date_completed', 'date_completed_gmt', 'customer_id', 'billing', 'shipping',
                    'line_items', 'meta_data', 'payment_method', 'payment_method_title',
                    'shipping_total', 'discount_total', 'total_tax', 'customer_note', 'fee_lines', 'date_paid', 'transaction_id',
                ]));
            }
        }

        $resp_data = [
            'success'    => true,
            'date_basis' => $date_basis,
            'orders'     => $orders,
            'total'      => (int) ($result->total ?? count($orders)),
            'total_pages'=> (int) ($result->max_num_pages ?? 1),
        ];
        $keyset_verified = $applied_sort && ($cursor === null || $applied_predicate);
        if ($keyset_verified) {
            $resp_data['keyset_capability'] = 'v1';
        }

        $resp = new WP_REST_Response($resp_data, 200);
        if ($keyset_verified) {
            $resp->header('X-Mumbai-Keyset-Capability', 'v1');
        }
        return $resp;
    } catch (Throwable $error) {
        mumbai_log('Employee order query failed: ' . $error->getMessage());
        return new WP_Error('employee_orders_unavailable', 'Could not load employee orders.', ['status' => 500]);
    } finally {
        if ($alarm_clause_filter) {
            remove_filter('woocommerce_orders_table_query_clauses', $alarm_clause_filter, 10);
        }
        if ($alarm_post_filter) {
            remove_filter('posts_clauses', $alarm_post_filter, 10);
        }
    }
}

/** Return one customer's order history page and line items without a global cap. */
function mumbai_admin_get_customer_payments(WP_REST_Request $request) {
    global $wpdb;
    $user_id = absint($request->get_param('id'));
    if (!$user_id) {
        return new WP_Error('invalid_user', 'Valid Customer ID required.', ['status' => 400]);
    }

    $table = $wpdb->prefix . 'mumbai_payment_intents';
    if ($wpdb->get_var($wpdb->prepare('SHOW TABLES LIKE %s', $table)) !== $table) {
        return new WP_Error('payments_unavailable', 'Payment records table is unavailable.', ['status' => 503]);
    }

    $cursor = (string) ($request->get_param('cursor') ?? '');
    $cursor_sql = '';
    $query_args = [$user_id];
    if ($cursor !== '') {
        if (!preg_match('/\A[A-Za-z0-9_]{1,64}\z/', $cursor)) {
            return new WP_Error('invalid_cursor', 'Invalid payment history cursor.', ['status' => 400]);
        }
        $anchor = $wpdb->get_row($wpdb->prepare(
            "SELECT created_at, rzp_order_id FROM {$table} WHERE user_id = %d AND rzp_order_id = %s",
            $user_id, $cursor
        ), ARRAY_A);
        if ($wpdb->last_error) return new WP_Error('payments_query_failed', 'Could not read customer payment records.', ['status' => 503]);
        if (!$anchor) return new WP_Error('invalid_cursor', 'Payment history cursor was not found.', ['status' => 400]);
        $cursor_sql = ' AND (created_at < %s OR (created_at = %s AND rzp_order_id < %s))';
        array_push($query_args, $anchor['created_at'], $anchor['created_at'], $anchor['rzp_order_id']);
    }

    $rows = $wpdb->get_results($wpdb->prepare(
        "SELECT 
            rzp_order_id,
            rzp_payment_id,
            amount_paise,
            captured_amount_paise,
            status,
            wc_order_id,
            refund_id,
            created_at,
            updated_at,
            first_paid_at
         FROM {$table}
         WHERE user_id = %d {$cursor_sql}
         ORDER BY created_at DESC, rzp_order_id DESC
         LIMIT 11",
        ...$query_args
    ), ARRAY_A);

    if ($wpdb->last_error) {
        return new WP_Error('payments_query_failed', 'Could not read customer payment records.', ['status' => 503]);
    }

    $has_more = count($rows) > 10;
    if ($has_more) array_pop($rows);
    $next_cursor = $has_more ? (string) end($rows)['rzp_order_id'] : null;
    $payments = [];
    foreach ($rows as $r) {
        $amount_paise = (int) $r['amount_paise'];
        $captured_paise = (int) $r['captured_amount_paise'];
        $wc_order_id = !empty($r['wc_order_id']) ? (int) $r['wc_order_id'] : null;
        $status = (string) $r['status'];
        $refund_id = !empty($r['refund_id']) ? (string) $r['refund_id'] : null;

        // Plain outcome label based strictly on stored evidence
        $outcome_label = 'Payment capture not confirmed';
        $outcome_type = 'unconfirmed';

        if ($status === 'refunded') {
            $outcome_label = 'Refunded';
            $outcome_type = 'refunded';
        } elseif ($status === 'refund_pending') {
            $outcome_label = 'Refund pending';
            $outcome_type = 'refund_pending';
        } elseif (in_array($status, ['refund_failed', 'refund_escalated', 'reconciliation_escalated'], true) || (!empty($refund_id) && $status !== 'refunded')) {
            $outcome_label = 'Needs review';
            $outcome_type = 'needs_review';
        } elseif ($wc_order_id) {
            $outcome_label = "Order created · #{$wc_order_id}";
            $outcome_type = 'order_created';
        } elseif ($status === 'paid' || $status === 'captured' || ($captured_paise > 0 && $captured_paise >= $amount_paise)) {
            $outcome_label = 'Payment captured · Order not created yet';
            $outcome_type = 'captured_no_order';
        } elseif ($status === 'failed' || $status === 'amount_mismatch' || $status === 'quarantined') {
            $outcome_label = 'Payment capture not confirmed';
            $outcome_type = 'failed';
        }

        $payments[] = [
            'rzp_order_id'          => (string) $r['rzp_order_id'],
            'rzp_payment_id'        => (string) ($r['rzp_payment_id'] ?? ''),
            'amount'                => (int) round($amount_paise / 100),
            'amount_paise'          => $amount_paise,
            'captured_amount_paise' => $captured_paise,
            'status'                => $status,
            'wc_order_id'           => $wc_order_id,
            'refund_id'             => $refund_id,
            'outcome_label'         => $outcome_label,
            'outcome_type'          => $outcome_type,
            'date'                  => !empty($r['first_paid_at']) ? $r['first_paid_at'] : $r['created_at'],
            'created_at'            => $r['created_at'],
        ];
    }

    return rest_ensure_response([
        'success'  => true,
        'payments' => $payments,
        'has_more' => $has_more,
        'next_cursor' => $next_cursor,
    ]);
}

function mumbai_admin_lookup_payment_reference(WP_REST_Request $request) {
    global $wpdb;
    $ref = sanitize_text_field(trim($request->get_param('ref') ?? ''));
    if (empty($ref)) {
        return new WP_Error('missing_ref', 'Payment reference (order_... or pay_...) required.', ['status' => 400]);
    }

    $table = $wpdb->prefix . 'mumbai_payment_intents';
    if ($wpdb->get_var($wpdb->prepare('SHOW TABLES LIKE %s', $table)) !== $table) {
        return new WP_Error('payments_unavailable', 'Payment records table is unavailable.', ['status' => 503]);
    }

    $row = $wpdb->get_row($wpdb->prepare(
        "SELECT 
            rzp_order_id,
            rzp_payment_id,
            user_id,
            amount_paise,
            captured_amount_paise,
            status,
            wc_order_id,
            refund_id,
            created_at,
            updated_at,
            first_paid_at
         FROM {$table}
         WHERE rzp_order_id = %s OR rzp_payment_id = %s
         LIMIT 1",
        $ref, $ref
    ), ARRAY_A);

    if ($wpdb->last_error) {
        return new WP_Error('payments_query_failed', 'Could not read payment record.', ['status' => 503]);
    }

    if (!$row) {
        return rest_ensure_response([
            'success' => true,
            'found'   => false,
            'payment' => null,
            'message' => 'No matching payment record found',
        ]);
    }

    $amount_paise = (int) $row['amount_paise'];
    $captured_paise = (int) $row['captured_amount_paise'];
    $wc_order_id = !empty($row['wc_order_id']) ? (int) $row['wc_order_id'] : null;
    $status = (string) $row['status'];
    $refund_id = !empty($row['refund_id']) ? (string) $row['refund_id'] : null;

    $outcome_label = 'Payment capture not confirmed';
    $outcome_type = 'unconfirmed';

    if ($status === 'refunded') {
        $outcome_label = 'Refunded';
        $outcome_type = 'refunded';
    } elseif ($status === 'refund_pending') {
        $outcome_label = 'Refund pending';
        $outcome_type = 'refund_pending';
    } elseif (in_array($status, ['refund_failed', 'refund_escalated', 'reconciliation_escalated'], true) || (!empty($refund_id) && $status !== 'refunded')) {
        $outcome_label = 'Needs review';
        $outcome_type = 'needs_review';
    } elseif ($wc_order_id) {
        $outcome_label = "Order created · #{$wc_order_id}";
        $outcome_type = 'order_created';
    } elseif ($status === 'paid' || $status === 'captured' || ($captured_paise > 0 && $captured_paise >= $amount_paise)) {
        $outcome_label = 'Payment captured · Order not created yet';
        $outcome_type = 'captured_no_order';
    } elseif ($status === 'failed' || $status === 'amount_mismatch' || $status === 'quarantined') {
        $outcome_label = 'Payment capture not confirmed';
        $outcome_type = 'failed';
    }

    return rest_ensure_response([
        'success' => true,
        'found'   => true,
        'payment' => [
            'rzp_order_id'          => (string) $row['rzp_order_id'],
            'rzp_payment_id'        => (string) ($row['rzp_payment_id'] ?? ''),
            'user_id'               => (int) $row['user_id'],
            'amount'                => (int) round($amount_paise / 100),
            'amount_paise'          => $amount_paise,
            'captured_amount_paise' => $captured_paise,
            'status'                => $status,
            'wc_order_id'           => $wc_order_id,
            'refund_id'             => $refund_id,
            'outcome_label'         => $outcome_label,
            'outcome_type'          => $outcome_type,
            'date'                  => !empty($row['first_paid_at']) ? $row['first_paid_at'] : $row['created_at'],
            'created_at'            => $row['created_at'],
        ],
    ]);
}

function mumbai_admin_get_customer_orders(WP_REST_Request $request) {
    global $wpdb;

    $customer_id = absint($request->get_param('id'));
    $page = max(1, absint($request->get_param('page') ?? 1));
    $per_page = min(50, max(1, absint($request->get_param('per_page') ?? 10)));
    $offset = ($page - 1) * $per_page;
    $table_orders = $wpdb->prefix . 'wc_orders';
    if (!$customer_id || $wpdb->get_var($wpdb->prepare('SHOW TABLES LIKE %s', $table_orders)) !== $table_orders) {
        return new WP_Error('customer_history_unavailable', 'Customer order history is unavailable.', ['status' => 404]);
    }

    $customer = get_userdata($customer_id);
    if (!$customer) {
        return new WP_Error('customer_not_found', 'Customer was not found.', ['status' => 404]);
    }
    // Do not match by billing email: account deletion intentionally unlinks
    // retained orders (customer_id = 0), and a later account may reuse it.
    $where = 'customer_id = %d';
    $where_args = [$customer_id];
    $where .= " AND status NOT IN ('wc-trash', 'trash')";

    $total_raw = $wpdb->get_var($wpdb->prepare(
        "SELECT COUNT(*) FROM {$table_orders} WHERE {$where}",
        ...$where_args
    ));
    if ($wpdb->last_error) {
        return new WP_Error('customer_history_query_failed', 'Database error querying customer orders count.', ['status' => 500]);
    }
    $total = (int) $total_raw;

    $order_rows = $wpdb->get_results($wpdb->prepare(
        "SELECT id, date_created_gmt, total_amount, status, payment_method, payment_method_title
         FROM {$table_orders}
         WHERE {$where}
         ORDER BY date_created_gmt DESC, id DESC
         LIMIT %d OFFSET %d",
        ...array_merge($where_args, [$per_page, $offset])
    ), ARRAY_A);
    if ($wpdb->last_error) {
        return new WP_Error('customer_history_query_failed', 'Database error querying customer orders list.', ['status' => 500]);
    }
    $order_rows = $order_rows ?: [];

    $orders = [];
    $order_ids = [];
    foreach ($order_rows as $row) {
        $id = (int) $row['id'];
        $order_ids[] = $id;
        $orders[$id] = [
            'id'             => $id,
            'order_number'   => (string) $id,
            'date'           => $row['date_created_gmt'] ? gmdate('c', strtotime($row['date_created_gmt'] . ' UTC')) : null,
            'total'          => (float) $row['total_amount'],
            'status'         => str_replace('wc-', '', (string) $row['status']),
            'payment_method' => $row['payment_method_title'] ?: match ($row['payment_method']) {
                'cod' => 'Cash on Delivery',
                'razorpay' => 'Online Payment',
                default => 'Unspecified',
            },
            'items'          => [],
        ];
    }

    if (!empty($order_ids)) {
        $table_items = $wpdb->prefix . 'woocommerce_order_items';
        $table_itemmeta = $wpdb->prefix . 'woocommerce_order_itemmeta';
        $has_items = $wpdb->get_var($wpdb->prepare('SHOW TABLES LIKE %s', $table_items)) === $table_items;
        $has_itemmeta = $wpdb->get_var($wpdb->prepare('SHOW TABLES LIKE %s', $table_itemmeta)) === $table_itemmeta;
        if ($has_items && $has_itemmeta) {
            $placeholders = implode(',', array_fill(0, count($order_ids), '%d'));
            $item_rows = $wpdb->get_results($wpdb->prepare(
                "SELECT items.order_id, items.order_item_name,
                        MAX(CASE WHEN meta.meta_key = '_product_id' THEN meta.meta_value END) AS product_id,
                        MAX(CASE WHEN meta.meta_key = '_qty' THEN meta.meta_value END) AS quantity,
                        MAX(CASE WHEN meta.meta_key = '_line_total' THEN meta.meta_value END) AS line_total
                 FROM {$table_items} items
                 LEFT JOIN {$table_itemmeta} meta ON meta.order_item_id = items.order_item_id
                   AND meta.meta_key IN ('_product_id', '_qty', '_line_total')
                 WHERE items.order_item_type = 'line_item' AND items.order_id IN ({$placeholders})
                 GROUP BY items.order_id, items.order_item_id, items.order_item_name
                 ORDER BY items.order_id DESC, items.order_item_id ASC",
                ...$order_ids
            ), ARRAY_A);
            if ($wpdb->last_error) {
                return new WP_Error('customer_history_query_failed', 'Database error querying order items.', ['status' => 500]);
            }
            $item_rows = $item_rows ?: [];
            foreach ($item_rows as $item) {
                $order_id = (int) $item['order_id'];
                if (!isset($orders[$order_id])) continue;
                $orders[$order_id]['items'][] = [
                    'product_id' => (int) $item['product_id'],
                    'name'       => (string) $item['order_item_name'],
                    'quantity'   => (float) $item['quantity'],
                    'total'      => (float) $item['line_total'],
                ];
            }
        }
    }

    return rest_ensure_response([
        'success'    => true,
        'page'       => $page,
        'per_page'   => $per_page,
        'total'      => $total,
        'totalPages' => max(1, (int) ceil($total / $per_page)),
        'orders'     => array_values($orders),
    ]);
}

/**
 * ─────────────────────────────────────────────
 * CUSTOMER SUSPENSION HELPERS & ADMIN ENDPOINTS
 * ─────────────────────────────────────────────
 */

/**
 * Check whether a user is currently suspended from placing orders.
 * Expired suspensions evaluate to false automatically.
 */
function mumbai_is_customer_suspended($user_id) {
    $user_id = absint($user_id);
    if (!$user_id) {
        return false;
    }

    $user = get_user_by('id', $user_id);
    $identity_suspension = null;
    if ($user) {
        $identity_suspension = mumbai_get_identity_suspension_record(
            $user->user_email,
            (string) get_user_meta($user_id, '_google_sub', true)
        );
        // Fail closed if the durable suspension store cannot be read. A DB
        // error must never turn a previously stored restriction into access.
        if (is_wp_error($identity_suspension)) {
            return true;
        }
        if ($identity_suspension && mumbai_suspension_record_is_active($identity_suspension)) {
            return true;
        }
    }

    $is_suspended = get_user_meta($user_id, '_mumbai_customer_suspended', true);
    if ($is_suspended !== 'yes' && $is_suspended !== '1' && $is_suspended !== true) {
        return false;
    }

    $expires_at = (int) get_user_meta($user_id, '_mumbai_customer_suspension_expires_at', true);
    // If expires_at > 0 and time() >= expires_at, temporary suspension has expired
    if ($expires_at > 0 && time() >= $expires_at) {
        return false;
    }

    return true;
}

/** Durable identity-based suspension records survive deletion of the WP user. */
function mumbai_customer_suspensions_table_name() {
    global $wpdb;
    return $wpdb->prefix . 'mumbai_customer_suspensions';
}

function mumbai_upgrade_customer_suspensions_table() {
    global $wpdb;
    $table = mumbai_customer_suspensions_table_name();
    $exists = $wpdb->get_var($wpdb->prepare('SHOW TABLES LIKE %s', $table)) === $table;
    if ((int) get_option('mumbai_customer_suspensions_schema_version', 0) >= 1 && $exists) {
        return;
    }

    require_once ABSPATH . 'wp-admin/includes/upgrade.php';
    $charset_collate = $wpdb->get_charset_collate();
    dbDelta("CREATE TABLE {$table} (
        email_hash CHAR(64) NOT NULL,
        google_sub_hash CHAR(64) NOT NULL DEFAULT '',
        expires_at BIGINT UNSIGNED NOT NULL DEFAULT 0,
        duration VARCHAR(32) NOT NULL DEFAULT 'permanent',
        reason TEXT NOT NULL,
        suspended_at BIGINT UNSIGNED NOT NULL DEFAULT 0,
        suspended_by BIGINT UNSIGNED NOT NULL DEFAULT 0,
        PRIMARY KEY  (email_hash),
        KEY google_sub_hash (google_sub_hash),
        KEY expires_at (expires_at)
    ) {$charset_collate};");

    $exists = $wpdb->get_var($wpdb->prepare('SHOW TABLES LIKE %s', $table)) === $table;
    if (!$exists) {
        mumbai_log('Customer suspension table migration failed: ' . $wpdb->last_error);
        return;
    }

    // Migrate currently suspended accounts before marking the schema complete.
    // This protects legacy suspensions even if those customers never sign in
    // again before deleting their WordPress account.
    $page = 1;
    do {
        $legacy_users = get_users([
            'meta_query' => [[
                'key' => '_mumbai_customer_suspended',
                'value' => ['yes', '1'],
                'compare' => 'IN',
            ]],
            'number' => 100,
            'paged' => $page,
            'fields' => 'all',
        ]);
        foreach ($legacy_users as $legacy_user) {
            $expires_at = (int) get_user_meta($legacy_user->ID, '_mumbai_customer_suspension_expires_at', true);
            if ($expires_at > 0 && time() >= $expires_at) {
                continue;
            }
            $saved = mumbai_store_customer_suspension(
                $legacy_user->user_email,
                (string) get_user_meta($legacy_user->ID, '_google_sub', true),
                $expires_at,
                (string) get_user_meta($legacy_user->ID, '_mumbai_customer_suspension_duration', true) ?: ($expires_at === 0 ? 'permanent' : 'temporary'),
                (string) get_user_meta($legacy_user->ID, '_mumbai_customer_suspension_reason', true),
                (int) get_user_meta($legacy_user->ID, '_mumbai_customer_suspended_by', true)
            );
            if (is_wp_error($saved)) {
                mumbai_log('Legacy customer suspension migration deferred: ' . $saved->get_error_message());
                return;
            }
        }
        $page++;
    } while (count($legacy_users) === 100);

    update_option('mumbai_customer_suspensions_schema_version', 1, false);
}
add_action('init', 'mumbai_upgrade_customer_suspensions_table', 32);

function mumbai_suspension_identity_hash($value) {
    $value = trim((string) $value);
    if ($value === '') {
        return '';
    }
    return hash_hmac('sha256', $value, wp_salt('auth'));
}

function mumbai_suspension_record_is_active($record) {
    $expires_at = isset($record->expires_at) ? (int) $record->expires_at : 0;
    return $expires_at === 0 || time() < $expires_at;
}

/** Returns a row, null when no identity matches, or WP_Error on DB failure. */
function mumbai_get_identity_suspension_record($email, $google_sub = '') {
    global $wpdb;
    $email = strtolower(trim(sanitize_email((string) $email)));
    $email_hash = mumbai_suspension_identity_hash($email);
    $google_sub_hash = mumbai_suspension_identity_hash($google_sub);
    if ($email_hash === '' && $google_sub_hash === '') {
        return null;
    }

    $table = mumbai_customer_suspensions_table_name();
    if ($email_hash !== '' && $google_sub_hash !== '') {
        $sql = $wpdb->prepare(
            "SELECT * FROM {$table} WHERE email_hash = %s OR (google_sub_hash <> '' AND google_sub_hash = %s) ORDER BY suspended_at DESC",
            $email_hash,
            $google_sub_hash
        );
    } elseif ($email_hash !== '') {
        $sql = $wpdb->prepare("SELECT * FROM {$table} WHERE email_hash = %s", $email_hash);
    } else {
        $sql = $wpdb->prepare("SELECT * FROM {$table} WHERE google_sub_hash = %s", $google_sub_hash);
    }

    $wpdb->last_error = '';
    $rows = $wpdb->get_results($sql);
    if ($wpdb->last_error !== '') {
        return new WP_Error('suspension_store_unavailable', 'Customer suspension status could not be verified.', ['status' => 503]);
    }
    foreach ((array) $rows as $row) {
        if (mumbai_suspension_record_is_active($row)) {
            return $row;
        }
    }
    return null;
}

function mumbai_store_customer_suspension($email, $google_sub, $expires_at, $duration, $reason, $admin_id) {
    global $wpdb;
    $email = strtolower(trim(sanitize_email((string) $email)));
    $email_hash = mumbai_suspension_identity_hash($email);
    if ($email_hash === '') {
        return new WP_Error('invalid_suspension_identity', 'A verified customer email is required.', ['status' => 400]);
    }

    $table = mumbai_customer_suspensions_table_name();
    $result = $wpdb->replace(
        $table,
        [
            'email_hash' => $email_hash,
            'google_sub_hash' => mumbai_suspension_identity_hash($google_sub),
            'expires_at' => max(0, (int) $expires_at),
            'duration' => sanitize_text_field((string) $duration),
            'reason' => sanitize_textarea_field((string) $reason),
            'suspended_at' => time(),
            'suspended_by' => absint($admin_id),
        ],
        ['%s', '%s', '%d', '%s', '%s', '%d', '%d']
    );
    if ($result === false) {
        return new WP_Error('suspension_store_unavailable', 'The durable suspension could not be saved.', ['status' => 503]);
    }
    return true;
}

function mumbai_delete_customer_suspension_record($email, $google_sub = '') {
    global $wpdb;
    $email = strtolower(trim(sanitize_email((string) $email)));
    $email_hash = mumbai_suspension_identity_hash($email);
    if ($email_hash === '') {
        return new WP_Error('invalid_suspension_identity', 'A valid customer email is required.', ['status' => 400]);
    }
    $wpdb->last_error = '';
    $google_sub_hash = mumbai_suspension_identity_hash($google_sub);
    if ($google_sub_hash !== '') {
        $deleted = $wpdb->query($wpdb->prepare(
            'DELETE FROM ' . mumbai_customer_suspensions_table_name() . ' WHERE email_hash = %s OR google_sub_hash = %s',
            $email_hash,
            $google_sub_hash
        ));
    } else {
        $deleted = $wpdb->delete(mumbai_customer_suspensions_table_name(), ['email_hash' => $email_hash], ['%s']);
    }
    if ($deleted === false || $wpdb->last_error !== '') {
        return new WP_Error('suspension_store_unavailable', 'The durable suspension could not be removed.', ['status' => 503]);
    }
    return true;
}

/**
 * Get detailed suspension status and metadata for a user.
 */
function mumbai_get_customer_suspension_details($user_id) {
    $user_id = absint($user_id);
    if (!$user_id) {
        return [
            'is_suspended'         => false,
            'duration'             => null,
            'expires_at'           => null,
            'expires_at_timestamp' => 0,
            'reason'               => '',
            'is_permanent'         => false,
        ];
    }

    $is_suspended_meta = get_user_meta($user_id, '_mumbai_customer_suspended', true);
    $raw_suspended = ($is_suspended_meta === 'yes' || $is_suspended_meta === '1' || $is_suspended_meta === true);
    $expires_at = (int) get_user_meta($user_id, '_mumbai_customer_suspension_expires_at', true);
    $reason = (string) get_user_meta($user_id, '_mumbai_customer_suspension_reason', true);
    $duration = (string) get_user_meta($user_id, '_mumbai_customer_suspension_duration', true);

    $user = get_user_by('id', $user_id);
    $identity_record = $user
        ? mumbai_get_identity_suspension_record($user->user_email, (string) get_user_meta($user_id, '_google_sub', true))
        : null;
    if (is_wp_error($identity_record)) return $identity_record;
    $is_active = $raw_suspended;
    if ($identity_record && mumbai_suspension_record_is_active($identity_record)) {
        $raw_suspended = true;
        $expires_at = (int) $identity_record->expires_at;
        $reason = (string) $identity_record->reason;
        $duration = (string) $identity_record->duration;
        $is_active = true;
    }
    if ($raw_suspended && $expires_at > 0 && time() >= $expires_at) {
        $is_active = false;
    }

    return [
        'is_suspended'         => $is_active,
        'duration'             => $duration ?: ($expires_at === 0 && $raw_suspended ? 'permanent' : null),
        'expires_at'           => $expires_at > 0 ? date('c', $expires_at) : null,
        'expires_at_timestamp' => $expires_at > 0 ? $expires_at : 0,
        'reason'               => $reason,
        'is_permanent'         => $is_active && ($expires_at === 0),
    ];
}

/**
 * REST Callback: Look up customer suspension status by email
 */
function mumbai_admin_customer_suspension_lookup(WP_REST_Request $request) {
    $email = sanitize_email($request->get_param('email') ?? '');
    if (empty($email)) {
        return new WP_Error('missing_email', 'Customer email address is required.', ['status' => 400]);
    }

    $user = get_user_by('email', $email);
    if (!$user) {
        $user = get_user_by('login', $email);
    }
    if (!$user) {
        $record = mumbai_get_identity_suspension_record($email);
        if (is_wp_error($record)) {
            return $record;
        }
        if (!$record) {
            return new WP_Error('customer_not_found', 'No customer account or suspension record was found for that email.', ['status' => 404]);
        }
        return rest_ensure_response([
            'success' => true,
            'customer' => [
                'id' => 0,
                'email' => strtolower(trim($email)),
                'name' => '',
                'first_name' => '',
                'last_name' => '',
                'phone' => '',
                'roles' => [],
                'registered_at' => null,
                'account_exists' => false,
                'is_suspended' => mumbai_suspension_record_is_active($record),
                'duration' => (string) $record->duration,
                'expires_at' => (int) $record->expires_at > 0 ? date('c', (int) $record->expires_at) : null,
                'expires_at_timestamp' => (int) $record->expires_at,
                'reason' => (string) $record->reason,
                'is_permanent' => mumbai_suspension_record_is_active($record) && (int) $record->expires_at === 0,
            ],
        ]);
    }

    $roles = (array) $user->roles;
    if (in_array('administrator', $roles, true)) {
        return new WP_Error('invalid_target', 'Administrator accounts cannot be suspended.', ['status' => 400]);
    }
    if (in_array('employee', $roles, true)) {
        return new WP_Error('invalid_target', 'Employee accounts cannot be suspended.', ['status' => 400]);
    }

    $is_customer = in_array('customer', $roles, true) || in_array('subscriber', $roles, true);
    if (!$is_customer) {
        return new WP_Error('invalid_target', 'Only registered customer accounts can be suspended.', ['status' => 400]);
    }

    $suspension = mumbai_get_customer_suspension_details($user->ID);
    if (is_wp_error($suspension)) return $suspension;

    $first_name = (string) get_user_meta($user->ID, 'first_name', true);
    $last_name = (string) get_user_meta($user->ID, 'last_name', true);
    $display_name = trim($user->display_name);
    if (empty($display_name)) {
        $display_name = trim("{$first_name} {$last_name}") ?: $user->user_login;
    }

    $phone = mumbai_get_user_contact_phone($user->ID);

    return rest_ensure_response([
        'success'  => true,
        'customer' => [
            'id'                   => (int) $user->ID,
            'email'                => strtolower(trim($user->user_email)),
            'name'                 => $display_name,
            'first_name'           => $first_name,
            'last_name'            => $last_name,
            'phone'                => $phone,
            'roles'                => $roles,
            'registered_at'        => $user->user_registered ? date('c', strtotime($user->user_registered)) : null,
            'is_suspended'         => $suspension['is_suspended'],
            'account_exists'       => true,
            'duration'             => $suspension['duration'],
            'expires_at'           => $suspension['expires_at'],
            'expires_at_timestamp' => $suspension['expires_at_timestamp'],
            'reason'               => $suspension['reason'],
            'is_permanent'         => $suspension['is_permanent'],
        ],
    ]);
}

/**
 * REST Callback: Suspend a customer account
 */
function mumbai_admin_customer_suspension_suspend(WP_REST_Request $request) {
    $email = sanitize_email($request->get_param('email') ?? '');
    $raw_duration = sanitize_text_field($request->get_param('duration') ?? '');
    $reason = sanitize_text_field($request->get_param('reason') ?? '');
    $admin_id = absint($request->get_param('admin_id') ?? 0);

    if (empty($email)) {
        return new WP_Error('missing_email', 'Customer email address is required.', ['status' => 400]);
    }

    $user = get_user_by('email', $email);
    if (!$user) {
        $user = get_user_by('login', $email);
    }
    if (!$user) {
        return new WP_Error('customer_not_found', "No registered customer found with email: {$email}", ['status' => 404]);
    }

    $roles = (array) $user->roles;
    if (in_array('administrator', $roles, true)) {
        return new WP_Error('invalid_target', 'Administrator accounts cannot be suspended.', ['status' => 400]);
    }
    if (in_array('employee', $roles, true)) {
        return new WP_Error('invalid_target', 'Employee accounts cannot be suspended.', ['status' => 400]);
    }

    $is_customer = in_array('customer', $roles, true) || in_array('subscriber', $roles, true);
    if (!$is_customer) {
        return new WP_Error('invalid_target', 'Only registered customer accounts can be suspended.', ['status' => 400]);
    }

    // Normalize duration
    $norm_duration = strtolower(str_replace(' ', '_', trim($raw_duration)));
    $expires_at = 0;

    if ($norm_duration === '3_months' || $norm_duration === '3months') {
        $norm_duration = '3_months';
        $expires_at = strtotime('+3 months', time());
    } elseif ($norm_duration === '6_months' || $norm_duration === '6months') {
        $norm_duration = '6_months';
        $expires_at = strtotime('+6 months', time());
    } elseif ($norm_duration === 'permanent') {
        $norm_duration = 'permanent';
        $expires_at = 0;
    } else {
        return new WP_Error(
            'invalid_duration',
            'Invalid duration. Duration must be 3 months, 6 months, or Permanent.',
            ['status' => 400]
        );
    }

    // Store suspension metadata (sessions are NOT destroyed)
    global $wpdb;
    if ((string) $wpdb->get_var("SELECT GET_LOCK('mumbai_customer_suspension', 5)") !== '1') return new WP_Error('suspension_busy', 'Please retry the suspension change.', ['status' => 503]);
    try {
        if ($wpdb->query('START TRANSACTION') === false) throw new RuntimeException('Transaction start failed');
        $google_sub = (string) get_user_meta($user->ID, '_google_sub', true);
        $durable_result = mumbai_store_customer_suspension($user->user_email, $google_sub, $expires_at, $norm_duration, $reason, $admin_id);
        if (is_wp_error($durable_result)) {
            throw new RuntimeException('Suspension record write failed');
        }
        foreach (['_mumbai_customer_suspended' => 'yes', '_mumbai_customer_suspension_expires_at' => $expires_at, '_mumbai_customer_suspension_reason' => $reason, '_mumbai_customer_suspension_duration' => $norm_duration, '_mumbai_customer_suspended_at' => time(), '_mumbai_customer_suspended_by' => $admin_id] as $key => $value) {
            $wpdb->last_error = '';
            update_user_meta($user->ID, $key, $value);
            if ($wpdb->last_error !== '') throw new RuntimeException('Suspension metadata write failed');
        }
        if ($wpdb->query('COMMIT') === false) throw new RuntimeException('Transaction commit failed');
        clean_user_cache($user->ID);
    } catch (\Throwable $e) {
        $wpdb->query('ROLLBACK');
        clean_user_cache($user->ID);
        return new WP_Error('suspension_failed', 'Failed to save customer suspension.', ['status' => 500]);
    } finally {
        $wpdb->get_var("SELECT RELEASE_LOCK('mumbai_customer_suspension')");
    }

    mumbai_log("Customer {$user->ID} ({$email}) suspended for {$norm_duration} by admin {$admin_id}.");

    return rest_ensure_response([
        'success'  => true,
        'message'  => 'Customer account suspended successfully.',
        'customer' => [
            'id'                   => (int) $user->ID,
            'email'                => strtolower(trim($user->user_email)),
            'is_suspended'         => true,
            'duration'             => $norm_duration,
            'expires_at'           => $expires_at > 0 ? date('c', $expires_at) : null,
            'expires_at_timestamp' => $expires_at,
            'reason'               => $reason,
            'is_permanent'         => $expires_at === 0,
        ],
    ]);
}

/**
 * REST Callback: Unsuspend a customer account
 */
function mumbai_admin_customer_suspension_unsuspend(WP_REST_Request $request) {
    $email = sanitize_email($request->get_param('email') ?? '');
    $admin_id = absint($request->get_param('admin_id') ?? 0);

    if (empty($email)) {
        return new WP_Error('missing_email', 'Customer email address is required.', ['status' => 400]);
    }

    $user = get_user_by('email', $email);
    if (!$user) {
        $user = get_user_by('login', $email);
    }
    global $wpdb;
    if ((string) $wpdb->get_var("SELECT GET_LOCK('mumbai_customer_suspension', 5)") !== '1') return new WP_Error('suspension_busy', 'Please retry the suspension change.', ['status' => 503]);
    try {
        if ($wpdb->query('START TRANSACTION') === false) throw new RuntimeException('Transaction start failed');
        $durable_result = mumbai_delete_customer_suspension_record(
            $email,
            $user ? (string) get_user_meta($user->ID, '_google_sub', true) : ''
        );
        if (is_wp_error($durable_result)) {
            throw new RuntimeException('Suspension record deletion failed');
        }

        if ($user) {
            // Clear the legacy per-user copy as well as the durable identity record.
            foreach (['_mumbai_customer_suspended', '_mumbai_customer_suspension_expires_at', '_mumbai_customer_suspension_reason', '_mumbai_customer_suspension_duration'] as $key) {
                $wpdb->last_error = '';
                delete_user_meta($user->ID, $key);
                if ($wpdb->last_error !== '') throw new RuntimeException('Suspension metadata deletion failed');
            }
            foreach (['_mumbai_customer_unsuspended_at' => time(), '_mumbai_customer_unsuspended_by' => $admin_id] as $key => $value) {
                $wpdb->last_error = '';
                update_user_meta($user->ID, $key, $value);
                if ($wpdb->last_error !== '') throw new RuntimeException('Suspension metadata write failed');
            }
        }
        if ($wpdb->query('COMMIT') === false) throw new RuntimeException('Transaction commit failed');
        if ($user) clean_user_cache($user->ID);
    } catch (\Throwable $e) {
        $wpdb->query('ROLLBACK');
        if ($user) clean_user_cache($user->ID);
        return new WP_Error('unsuspend_failed', 'Failed to remove customer suspension.', ['status' => 500]);
    } finally {
        $wpdb->get_var("SELECT RELEASE_LOCK('mumbai_customer_suspension')");
    }

    mumbai_log('Customer suspension removed for ' . $email . ' by admin ' . $admin_id . ($user ? " (user {$user->ID})." : ' (account already deleted).'));

    return rest_ensure_response([
        'success'  => true,
        'message'  => 'Customer suspension removed successfully.',
        'customer' => [
            'id'           => $user ? (int) $user->ID : 0,
            'email'        => $user ? strtolower(trim($user->user_email)) : strtolower(trim($email)),
            'account_exists' => (bool) $user,
            'is_suspended' => false,
        ],
    ]);
}

/**
 * ─────────────────────────────────────────────
 * PAYMENT INTENT & ATOMIC LOCKING (Internal Node.js only)
 * ─────────────────────────────────────────────
 */

/**
 * ─────────────────────────────────────────────
 * DURABLE PAYMENT INTENTS & WEBHOOK EVENTS (MIGRATION & RECONCILIATION)
 * ─────────────────────────────────────────────
 */

/**
 * Verifies that the durable payment tables, required columns, and primary keys exist.
 *
 * @return bool True if all tables, required columns, and primary keys are present; false otherwise.
 */
function mumbai_verify_durable_payments_schema() {
    global $wpdb;

    $schema = [
        $wpdb->prefix . 'mumbai_payment_intents' => [
            'pk' => ['rzp_order_id'],
            'cols' => [
                'rzp_order_id', 'user_id', 'amount_paise', 'captured_amount_paise',
                'status', 'cart_fingerprint', 'checkout_payload', 'rzp_payment_id',
                'wc_order_id', 'refund_id', 'error_reason', 'attempts',
                'last_attempt_at', 'first_paid_at', 'next_retry_at', 'created_at', 'updated_at',
            ],
        ],
        $wpdb->prefix . 'mumbai_webhook_events' => [
            'pk' => ['event_id'],
            'cols' => [
                'event_id', 'event_type', 'rzp_order_id', 'rzp_payment_id',
                'raw_payload', 'status', 'attempts', 'next_retry_at', 'created_at', 'updated_at',
            ],
        ],
        $wpdb->prefix . 'mumbai_locks' => [
            'pk' => ['lock_key'],
            'cols' => ['lock_key', 'worker_id', 'locked_at'],
        ],
        $wpdb->prefix . 'mumbai_stock_reservations' => [
            'pk' => ['reservation_id', 'product_id'],
            'cols' => ['reservation_id', 'product_id', 'quantity', 'expires_at'],
        ],
    ];

    foreach ($schema as $table => $definition) {
        if ($wpdb->get_var($wpdb->prepare('SHOW TABLES LIKE %s', $table)) !== $table) {
            return false;
        }

        $col_rows = $wpdb->get_col("DESCRIBE `{$table}`");
        if (!is_array($col_rows)) {
            return false;
        }
        $missing_cols = array_diff($definition['cols'], $col_rows);
        if (!empty($missing_cols)) {
            return false;
        }

        $pk_rows = $wpdb->get_results("SHOW INDEX FROM `{$table}` WHERE Key_name = 'PRIMARY'", ARRAY_A);
        if (!is_array($pk_rows)) {
            return false;
        }
        $actual_pks = array_column($pk_rows, 'Column_name');
        if (array_values($definition['pk']) !== array_values($actual_pks)) {
            return false;
        }
    }

    return true;
}

function mumbai_run_durable_payments_migration($force = false) {
    global $wpdb;
    static $already_checked = false;
    if ($already_checked && !$force) {
        return;
    }

    $installed_ver = (int) get_option('mumbai_durable_db_ver', 0);
    $target_ver = 4;

    // Fast path: In WordPress, options are autoloaded into memory.
    // If already installed and verified, skip all DB queries.
    if ($installed_ver >= $target_ver && !$force) {
        if (get_option('mumbai_durable_db_v4_verified')) {
            $already_checked = true;
            return;
        }
        // One-time check for stores already marked version 4 without prior verification
        if (mumbai_verify_durable_payments_schema()) {
            update_option('mumbai_durable_db_v4_verified', 1);
            $already_checked = true;
            return;
        }
        // Schema is incomplete on an existing v4 store: proceed to repair below without dropping tables
        error_log('[Mumbai Auth] Durable payment schema incomplete on v4 store; running repair.');
    }

    $table_intents = $wpdb->prefix . 'mumbai_payment_intents';
    $table_events  = $wpdb->prefix . 'mumbai_webhook_events';
    $table_locks   = $wpdb->prefix . 'mumbai_locks';
    $table_stock   = $wpdb->prefix . 'mumbai_stock_reservations';

    require_once ABSPATH . 'wp-admin/includes/upgrade.php';
    $charset_collate = $wpdb->get_charset_collate();

    $sql_intents = "CREATE TABLE {$table_intents} (
        rzp_order_id varchar(64) NOT NULL,
        user_id bigint(20) unsigned NOT NULL,
        amount_paise bigint(20) unsigned NOT NULL,
        captured_amount_paise bigint(20) unsigned DEFAULT 0,
        status varchar(32) NOT NULL DEFAULT 'created',
        cart_fingerprint varchar(64) NOT NULL,
        checkout_payload longtext,
        rzp_payment_id varchar(64) DEFAULT NULL,
        wc_order_id bigint(20) unsigned DEFAULT NULL,
        refund_id varchar(64) DEFAULT NULL,
        error_reason text DEFAULT NULL,
        attempts int(10) unsigned NOT NULL DEFAULT 0,
        last_attempt_at datetime DEFAULT NULL,
        first_paid_at datetime DEFAULT NULL,
        next_retry_at datetime DEFAULT NULL,
        created_at datetime NOT NULL,
        updated_at datetime NOT NULL,
        PRIMARY KEY  (rzp_order_id),
        KEY idx_status_created (status, created_at),
        KEY idx_status_retry (status, next_retry_at),
        KEY idx_rzp_payment (rzp_payment_id),
        KEY idx_user (user_id)
    ) {$charset_collate};";

    $sql_events = "CREATE TABLE {$table_events} (
        event_id varchar(64) NOT NULL,
        event_type varchar(64) NOT NULL,
        rzp_order_id varchar(64) DEFAULT NULL,
        rzp_payment_id varchar(64) DEFAULT NULL,
        raw_payload longtext NOT NULL,
        status varchar(32) NOT NULL DEFAULT 'stored',
        attempts int(10) unsigned NOT NULL DEFAULT 0,
        next_retry_at datetime DEFAULT NULL,
        created_at datetime NOT NULL,
        updated_at datetime DEFAULT NULL,
        PRIMARY KEY  (event_id),
        KEY idx_rzp_order (rzp_order_id),
        KEY idx_status (status),
        KEY idx_status_retry (status, next_retry_at)
    ) {$charset_collate};";

    $sql_locks = "CREATE TABLE {$table_locks} (
        lock_key varchar(64) NOT NULL,
        worker_id varchar(64) NOT NULL,
        locked_at int(10) unsigned NOT NULL,
        PRIMARY KEY  (lock_key)
    ) {$charset_collate};";

    $sql_stock = "CREATE TABLE {$table_stock} (
        reservation_id varchar(64) NOT NULL,
        product_id bigint(20) unsigned NOT NULL,
        quantity decimal(20,6) unsigned NOT NULL,
        expires_at datetime NOT NULL,
        PRIMARY KEY  (reservation_id, product_id),
        KEY idx_product_expiry (product_id, expires_at)
    ) ENGINE=InnoDB {$charset_collate};";

    dbDelta($sql_intents);
    dbDelta($sql_events);
    dbDelta($sql_locks);
    dbDelta($sql_stock);

    if (mumbai_verify_durable_payments_schema()) {
        update_option('mumbai_durable_db_ver', $target_ver);
        update_option('mumbai_durable_db_v4_verified', 1);
        $already_checked = true;
    } else {
        $already_checked = false;
        error_log('[Mumbai Auth] Durable payment migration failed schema verification; version not bumped.');
    }
}
add_action('init', 'mumbai_run_durable_payments_migration');

// Older releases wrote local WordPress wall-clock values. Convert those once
// before any REST callback writes UTC timestamps. GET_LOCK serializes upgrades.
function mumbai_migrate_payment_clock_to_utc() {
    if (get_option('mumbai_payment_clock_utc_v1')) return;
    global $wpdb;
    $key = 'mumbai_payment_clock_utc_v1';
    if ((int) $wpdb->get_var($wpdb->prepare('SELECT GET_LOCK(%s, 5)', $key)) !== 1) return;
    try {
        if (get_option('mumbai_payment_clock_utc_v1')) return;
        if ($wpdb->query('START TRANSACTION') === false) throw new RuntimeException('Payment clock migration unavailable');
        $offset = (new DateTimeImmutable('now', wp_timezone()))->getOffset();
        foreach (['mumbai_payment_intents', 'mumbai_webhook_events'] as $suffix) {
            $table = $wpdb->prefix . $suffix;
            $columns = $suffix === 'mumbai_payment_intents' ? ['created_at', 'updated_at', 'last_attempt_at'] : ['created_at'];
            $parts = [];
            foreach ($columns as $column) $parts[] = "`{$column}` = DATE_SUB(`{$column}`, INTERVAL " . (int) $offset . ' SECOND)';
            if ($offset && $wpdb->query("UPDATE `{$table}` SET " . implode(', ', $parts)) === false) throw new RuntimeException('Payment clock conversion failed');
        }
        update_option('mumbai_payment_clock_utc_v1', 1);
        if ($wpdb->query('COMMIT') === false) throw new RuntimeException('Payment clock migration commit failed');
    } catch (Throwable $error) {
        $wpdb->query('ROLLBACK');
        wp_cache_delete('mumbai_payment_clock_utc_v1', 'options');
        wp_cache_delete('alloptions', 'options');
        error_log('[Mumbai Auth] ' . $error->getMessage());
    } finally { $wpdb->get_var($wpdb->prepare('SELECT RELEASE_LOCK(%s)', $key)); }
}
add_action('init', 'mumbai_migrate_payment_clock_to_utc', 11);

/**
 * Atomically holds managed WooCommerce stock for deferred Razorpay checkout.
 * This creates no WooCommerce order; the hold expires automatically if payment
 * is abandoned. Product rows are locked in sorted order, like WooCommerce's
 * own pessimistic stock reservation.
 */
function mumbai_reserve_checkout_stock(WP_REST_Request $request) {
    global $wpdb;
    if (!function_exists('wc_get_product') || !class_exists('WC_Data_Store')) {
        return new WP_Error('inventory_unavailable', 'WooCommerce inventory is unavailable.', ['status' => 503]);
    }

    $reservation_id = sanitize_text_field((string) $request->get_param('reservation_id'));
    $line_items = $request->get_param('line_items');
    $hold_minutes = min(120, max(5, absint($request->get_param('hold_minutes') ?: 15)));
    if (!preg_match('/^[A-Za-z0-9_-]{8,64}$/', $reservation_id) || !is_array($line_items) || empty($line_items) || count($line_items) > 100) {
        return new WP_Error('invalid_reservation', 'A valid reservation ID and line items are required.', ['status' => 400]);
    }

    $table = $wpdb->prefix . 'mumbai_stock_reservations';
    $quantities = [];
    foreach ($line_items as $item) {
        $product_id = absint($item['variation_id'] ?? 0) ?: absint($item['product_id'] ?? 0);
        $quantity = isset($item['quantity']) ? (float) $item['quantity'] : 0;
        if (!$product_id || $quantity <= 0 || $quantity > 10000) {
            return new WP_Error('invalid_line_item', 'Invalid product or quantity.', ['status' => 400]);
        }
        $product = wc_get_product($product_id);
        if (!$product || !$product->is_purchasable() || !$product->is_in_stock()) {
            return new WP_Error('out_of_stock', 'A product is unavailable.', ['status' => 409]);
        }
        if (!$product->managing_stock() || $product->backorders_allowed()) {
            continue;
        }
        $managed_id = absint($product->get_stock_managed_by_id());
        if (!$managed_id) {
            return new WP_Error('inventory_unavailable', 'Could not identify managed inventory.', ['status' => 503]);
        }
        $quantities[$managed_id] = ($quantities[$managed_id] ?? 0) + $quantity;
    }

    ksort($quantities, SORT_NUMERIC);
    if ($wpdb->query('START TRANSACTION') === false) {
        return new WP_Error('inventory_unavailable', 'Could not start an atomic inventory reservation.', ['status' => 503]);
    }
    try {
        foreach ($quantities as $product_id => $quantity) {
            // WooCommerce's data store query targets the authoritative stock row
            // and its FOR UPDATE lock serializes simultaneous checkout attempts.
            $stock_query = WC_Data_Store::load('product')->get_query_for_stock($product_id);
            $stock = $wpdb->get_var($stock_query . ' FOR UPDATE');
            if ($stock === null || $wpdb->last_error) {
                throw new RuntimeException('Could not lock WooCommerce stock row.');
            }
            // Avoid counting our custom holds twice here: this endpoint adds
            // them explicitly below, while normal WooCommerce checkout uses
            // the query filter further down.
            $GLOBALS['mumbai_skip_custom_reservation_filter'] = true;
            try {
                $wc_held = function_exists('wc_get_held_stock_quantity')
                    ? (float) wc_get_held_stock_quantity(wc_get_product($product_id))
                    : 0;
            } finally {
                unset($GLOBALS['mumbai_skip_custom_reservation_filter']);
            }
            $custom_held_raw = $wpdb->get_var($wpdb->prepare(
                "SELECT COALESCE(SUM(quantity), 0) FROM {$table} WHERE product_id = %d AND expires_at > UTC_TIMESTAMP() AND reservation_id != %s",
                $product_id,
                $reservation_id
            ));
            if ($custom_held_raw === null || $wpdb->last_error) {
                throw new RuntimeException('Could not verify existing stock reservations: ' . ($wpdb->last_error ?: 'database query error'));
            }
            $custom_held = (float) $custom_held_raw;
            if ((float) $stock - $wc_held - $custom_held < $quantity) {
                throw new DomainException('Not enough inventory remains for this checkout.');
            }
        }

        // Replace this token's previous rows atomically (idempotent renewal).
        $deleted = $wpdb->delete($table, ['reservation_id' => $reservation_id], ['%s']);
        if ($deleted === false || $wpdb->last_error) {
            throw new RuntimeException('Could not clear previous inventory reservations: ' . ($wpdb->last_error ?: 'delete failed'));
        }
        foreach ($quantities as $product_id => $quantity) {
            $inserted = $wpdb->insert($table, [
                'reservation_id' => $reservation_id,
                'product_id' => $product_id,
                'quantity' => $quantity,
                'expires_at' => gmdate('Y-m-d H:i:s', time() + ($hold_minutes * MINUTE_IN_SECONDS)),
            ], ['%s', '%d', '%f', '%s']);
            if ($inserted === false) {
                throw new RuntimeException('Could not persist inventory reservation.');
            }
        }
        if ($wpdb->query('COMMIT') === false) {
            throw new RuntimeException('Could not commit inventory reservation: ' . $wpdb->last_error);
        }
        return rest_ensure_response(['success' => true, 'reservation_id' => $reservation_id, 'expires_in_minutes' => $hold_minutes]);
    } catch (DomainException $error) {
        $wpdb->query('ROLLBACK');
        return new WP_Error('out_of_stock', $error->getMessage(), ['status' => 409]);
    } catch (Throwable $error) {
        $wpdb->query('ROLLBACK');
        error_log('[Mumbai Auth] Stock reservation failed: ' . $error->getMessage());
        return new WP_Error('inventory_unavailable', 'Inventory could not be safely reserved.', ['status' => 503]);
    }
}

function mumbai_release_checkout_stock(WP_REST_Request $request) {
    global $wpdb;
    $reservation_id = sanitize_text_field((string) $request->get_param('reservation_id'));
    if (!preg_match('/^[A-Za-z0-9_-]{8,64}$/', $reservation_id)) {
        return new WP_Error('invalid_reservation', 'A valid reservation ID is required.', ['status' => 400]);
    }
    $deleted = $wpdb->delete($wpdb->prefix . 'mumbai_stock_reservations', ['reservation_id' => $reservation_id], ['%s']);
    if ($deleted === false) {
        return new WP_Error('inventory_unavailable', 'Could not release inventory reservation.', ['status' => 503]);
    }
    return rest_ensure_response(['success' => true]);
}

/** Include deferred-payment holds in WooCommerce's native held-stock checks. */
function mumbai_include_deferred_holds_in_woocommerce_stock_query($query, $product_id, $exclude_order_id) {
    if (!empty($GLOBALS['mumbai_skip_custom_reservation_filter'])) {
        return $query;
    }
    global $wpdb;
    $table = $wpdb->prefix . 'mumbai_stock_reservations';
    $hold_query = $wpdb->prepare(
        "(SELECT COALESCE(SUM(quantity), 0) FROM {$table} WHERE product_id = %d AND expires_at > UTC_TIMESTAMP())",
        absint($product_id)
    );
    return preg_replace('/\\bFROM\\b/i', '+ ' . $hold_query . ' FROM', $query, 1);
}
add_filter('woocommerce_query_for_reserved_stock', 'mumbai_include_deferred_holds_in_woocommerce_stock_query', 10, 3);

/**
 * Adjust REST product object responses so catalog reflection includes held stock.
 * If reserved holds bring available stock to 0, marks stock_quantity as 0 and outofstock.
 */
function mumbai_adjust_rest_product_stock($response, $product, $request) {
    // Authorized inventory editors need physical stock, including held units,
    // for compare-and-set adjustments. Storefront reads still show availability.
    if ($request->get_param('context') === 'edit') return $response;
    if ($product && $product->managing_stock()) {
        $raw_stock = $product->get_stock_quantity();
        if ($raw_stock !== null && function_exists('wc_get_held_stock_quantity')) {
            $held = (float) wc_get_held_stock_quantity($product);
            $available = max(0, (float) $raw_stock - $held);
            $response->data['stock_quantity'] = (int) $available;
            if ($available <= 0 && !$product->backorders_allowed()) {
                $response->data['stock_status'] = 'outofstock';
            }
        }
    }
    return $response;
}
add_filter('woocommerce_rest_prepare_product_object', 'mumbai_adjust_rest_product_stock', 10, 3);

function mumbai_purge_stale_payment_intent_payloads() {
    global $wpdb;
    $wpdb->query($wpdb->prepare(
        "DELETE FROM {$wpdb->prefix}mumbai_stock_reservations WHERE expires_at <= %s",
        gmdate('Y-m-d H:i:s')
    ));
    $table_intents = $wpdb->prefix . 'mumbai_payment_intents';
    $retention_days = 7;
    $cutoff = date('Y-m-d H:i:s', time() - ($retention_days * DAY_IN_SECONDS));

    $wpdb->query($wpdb->prepare(
        "UPDATE {$table_intents} 
         SET checkout_payload = NULL 
         WHERE status IN ('order_created', 'refunded') 
           AND updated_at < %s 
           AND checkout_payload IS NOT NULL",
        $cutoff
    ));
}
add_action('mumbai_daily_maintenance', 'mumbai_purge_stale_payment_intent_payloads');
if (!wp_next_scheduled('mumbai_daily_maintenance')) {
    wp_schedule_event(time(), 'daily', 'mumbai_daily_maintenance');
}

function mumbai_payment_refund_operation(WP_REST_Request $request) {
    global $wpdb;
    $payment_id = sanitize_text_field((string) $request->get_param('payment_id'));
    $order_id = sanitize_text_field((string) $request->get_param('order_id'));
    $amount = $request->get_param('amount');
    if (!preg_match('/^[A-Za-z0-9_-]{1,64}$/', $payment_id) || !preg_match('/^[A-Za-z0-9_-]{1,64}$/', $order_id) || !is_numeric($amount) || (int) $amount <= 0) {
        return new WP_Error('invalid_refund_operation', 'Invalid refund operation.', ['status' => 400]);
    }
    $name = '_mumbai_refund_op_' . hash('sha256', $payment_id);
    $value = wp_json_encode([
        'payment_id' => $payment_id, 'order_id' => $order_id,
        'key' => 'refund_' . substr(hash('sha256', $payment_id), 0, 48),
        'body' => ['amount' => (int) $amount, 'speed' => 'optimum', 'notes' => ['reason' => 'Automatic full-refund recovery', 'rzp_order_id' => $order_id]],
    ]);
    $inserted = $wpdb->query($wpdb->prepare("INSERT IGNORE INTO {$wpdb->options} (option_name, option_value, autoload) VALUES (%s, %s, 'no')", $name, $value));
    if ($inserted === false) return new WP_Error('refund_operation_storage_failed', 'Refund operation storage unavailable.', ['status' => 503]);
    $stored = $wpdb->get_var($wpdb->prepare("SELECT option_value FROM {$wpdb->options} WHERE option_name = %s", $name));
    if ($wpdb->last_error || !$stored) return new WP_Error('refund_operation_storage_failed', 'Refund operation storage unavailable.', ['status' => 503]);
    $operation = json_decode($stored, true);
    if (!is_array($operation) || ($operation['payment_id'] ?? '') !== $payment_id || ($operation['order_id'] ?? '') !== $order_id) {
        return new WP_Error('refund_operation_conflict', 'Refund operation requires review.', ['status' => 409]);
    }
    return rest_ensure_response(['success' => true, 'operation' => $operation]);
}

function mumbai_payment_intent_store(WP_REST_Request $request) {
    global $wpdb;
    if (!get_option('mumbai_payment_clock_utc_v1')) return new WP_Error('payment_storage_upgrading', 'Payment storage upgrade pending.', ['status' => 503]);
    $rzp_order_id = sanitize_text_field($request->get_param('rzp_order_id'));
    $payload      = $request->get_param('payload');
    $expires_in   = absint($request->get_param('expires_in') ?? 3600);

    if (empty($rzp_order_id) || empty($payload)) {
        return new WP_Error('missing_params', 'rzp_order_id and payload are required.', ['status' => 400]);
    }

    if ($expires_in <= 0) $expires_in = 3600;

    // Backward-compatible transient fallback
    set_transient('_mumbai_pay_' . $rzp_order_id, $payload, $expires_in);

    // Durable store in wp_mumbai_payment_intents table
    mumbai_run_durable_payments_migration();
    $table = $wpdb->prefix . 'mumbai_payment_intents';
    $now = gmdate('Y-m-d H:i:s');

    $user_id = isset($payload['user_id']) ? absint($payload['user_id']) : (isset($payload['customer_id']) ? absint($payload['customer_id']) : 0);
    $payload['cart_revision'] = (string) get_user_meta($user_id, '_mumbai_cart_revision', true);
    $amount_paise = isset($payload['amount_paise']) ? absint($payload['amount_paise']) : (isset($payload['amount_in_paise']) ? absint($payload['amount_in_paise']) : (isset($payload['amount']) ? absint($payload['amount']) : 0));
    $cart_fingerprint = isset($payload['cart_fingerprint']) ? sanitize_text_field($payload['cart_fingerprint']) : '';
    $json_payload = wp_json_encode($payload);

    $stored = $wpdb->query($wpdb->prepare(
        "INSERT INTO {$table} (rzp_order_id, user_id, amount_paise, status, cart_fingerprint, checkout_payload, created_at, updated_at)
         VALUES (%s, %d, %d, 'created', %s, %s, %s, %s)
         ON DUPLICATE KEY UPDATE 
            user_id = VALUES(user_id),
            amount_paise = VALUES(amount_paise),
            cart_fingerprint = VALUES(cart_fingerprint),
            checkout_payload = VALUES(checkout_payload),
            updated_at = VALUES(updated_at)",
        $rzp_order_id, $user_id, $amount_paise, $cart_fingerprint, $json_payload, $now, $now
    ));
    if ($stored === false) {
        delete_transient('_mumbai_pay_' . $rzp_order_id);
        return new WP_Error('intent_storage_failed', 'Could not durably store payment session.', ['status' => 503]);
    }
    return rest_ensure_response(['success' => true]);
}

function mumbai_payment_intent_get(WP_REST_Request $request) {
    global $wpdb;
    $table = $wpdb->prefix . 'mumbai_payment_intents';
    if ($request->get_param('active_user_id')) {
        $user_id = absint($request->get_param('active_user_id'));
        $fingerprint = sanitize_text_field($request->get_param('cart_fingerprint') ?? '');
        $where = $fingerprint === '' ? '' : $wpdb->prepare(' AND cart_fingerprint = %s', $fingerprint);
        $active = $wpdb->get_var($wpdb->prepare(
            "SELECT rzp_order_id FROM {$table}
             WHERE user_id = %d AND status IN ('created', 'paid', 'orphan_payment', 'quarantined',
                 'refund_pending', 'refund_failed', 'refund_escalated', 'reconciliation_escalated', 'amount_mismatch')",
            $user_id
        ) . $where . " ORDER BY created_at DESC, rzp_order_id DESC LIMIT 1");
        if ($wpdb->last_error) return new WP_Error('intent_lookup_failed', 'Payment session lookup unavailable.', ['status' => 503]);
        $prepare_write = $request->get_param('prepare_cart_write') === true;
        // The caller holds the same account lease as checkout creation and payment finalization.
        if ($prepare_write && !$active && !update_user_meta($user_id, '_mumbai_cart_revision', wp_generate_uuid4())) {
            return new WP_Error('cart_revision_unavailable', 'Could not prepare the cart update.', ['status' => 503]);
        }
        return rest_ensure_response([
            'success' => true,
            'active_order_id' => $active ?: null,
            'account_checkout_checked' => $fingerprint === '',
            'cart_write_checked' => $prepare_write,
        ]);
    }
    $rzp_order_id = sanitize_text_field($request->get_param('rzp_order_id'));
    if (empty($rzp_order_id)) {
        return new WP_Error('missing_params', 'rzp_order_id is required.', ['status' => 400]);
    }

    $row = null;
    if ($wpdb->get_var("SHOW TABLES LIKE '{$table}'") === $table) {
        $row = $wpdb->get_row($wpdb->prepare("SELECT * FROM {$table} WHERE rzp_order_id = %s", $rzp_order_id), ARRAY_A);
    }

    $intent = null;
    if ($row) {
        $intent = !empty($row['checkout_payload']) ? json_decode($row['checkout_payload'], true) : [];
        if (!is_array($intent)) $intent = [];
        $intent['status'] = $row['status'];
        $intent['rzp_payment_id'] = $row['rzp_payment_id'];
        $intent['wc_order_id'] = (!is_null($row['wc_order_id']) && $row['wc_order_id'] !== '') ? (int) $row['wc_order_id'] : null;
        $intent['refund_id'] = $row['refund_id'];
        $intent['captured_amount_paise'] = (int) $row['captured_amount_paise'];
        $intent['attempts'] = (int) $row['attempts'];
        $intent['error_reason'] = $row['error_reason'];
        if (empty($intent['created_at'])) $intent['created_at'] = $row['created_at'];
        $intent['updated_at'] = $row['updated_at'];
        $intent['first_paid_at'] = $row['first_paid_at'] ?? null;
        $intent['next_retry_at'] = $row['next_retry_at'] ?? null;
    }

    if ($wpdb->last_error) return new WP_Error('intent_lookup_failed', 'Could not read payment state.', ['status' => 503]);
    if ($request->get_param('check_superseded') === true) {
        if (!$row || !in_array($row['status'], ['cancelled', 'abandoned'], true)) {
            return new WP_Error('checkout_state_changed', 'Could not verify the cancelled checkout.', ['status' => 409]);
        }
        $later = $wpdb->get_var($wpdb->prepare(
            "SELECT rzp_order_id FROM {$table}
             WHERE user_id = %d AND created_at > %s AND status <> 'test_archived' LIMIT 1",
            $row['user_id'], $row['created_at']
        ));
        if ($wpdb->last_error) return new WP_Error('intent_lookup_failed', 'Could not check for a later checkout.', ['status' => 503]);
        if ($later) return rest_ensure_response(['success' => true, 'has_newer_checkout' => true]);

        // SQL timestamps have second precision. Compare the checkout timestamps
        // recorded by Node when two checkouts were created in the same second.
        $same_second = $wpdb->get_col($wpdb->prepare(
            "SELECT checkout_payload FROM {$table} WHERE user_id = %d AND created_at = %s
             AND rzp_order_id <> %s AND status <> 'test_archived'",
            $row['user_id'], $row['created_at'], $rzp_order_id
        ));
        if ($wpdb->last_error) return new WP_Error('intent_lookup_failed', 'Could not check checkout timing.', ['status' => 503]);
        foreach ($same_second as $json) {
            $other = json_decode($json ?? '', true);
            if (!is_int($intent['created_at'] ?? null) || !is_int($other['created_at'] ?? null) ||
                $other['created_at'] === $intent['created_at']) {
                return new WP_Error('checkout_order_uncertain', 'Could not determine checkout order.', ['status' => 503]);
            }
            if ($other['created_at'] > $intent['created_at']) {
                return rest_ensure_response(['success' => true, 'has_newer_checkout' => true]);
            }
        }
        return rest_ensure_response(['success' => true, 'has_newer_checkout' => false]);
    }
    if (!$intent && !$request->get_param('fresh')) {
        $intent = get_transient('_mumbai_pay_' . $rzp_order_id);
    }

    return rest_ensure_response([
        'success' => true,
        'intent'  => $intent ? $intent : null,
        'raw_row' => $row ? $row : null,
    ]);
}

function mumbai_payment_intent_update_status(WP_REST_Request $request) {
    global $wpdb;
    if (!get_option('mumbai_payment_clock_utc_v1')) return new WP_Error('payment_storage_upgrading', 'Payment storage upgrade pending.', ['status' => 503]);
    $rzp_order_id = sanitize_text_field($request->get_param('rzp_order_id'));
    $from_status  = sanitize_text_field($request->get_param('from_status'));
    $to_status    = sanitize_text_field($request->get_param('to_status'));

    if (empty($rzp_order_id) || empty($to_status)) {
        return new WP_Error('missing_params', 'rzp_order_id and to_status are required.', ['status' => 400]);
    }

    mumbai_run_durable_payments_migration();
    $table = $wpdb->prefix . 'mumbai_payment_intents';
    $now = gmdate('Y-m-d H:i:s');

    $rzp_payment_id = $request->get_param('rzp_payment_id') ? sanitize_text_field($request->get_param('rzp_payment_id')) : null;
    $wc_order_id    = $request->get_param('wc_order_id') ? absint($request->get_param('wc_order_id')) : null;
    $refund_id      = $request->get_param('refund_id') ? sanitize_text_field($request->get_param('refund_id')) : null;
    $error_reason   = $request->get_param('error_reason') ? sanitize_text_field($request->get_param('error_reason')) : null;
    $captured_paise = $request->get_param('captured_amount_paise') ? absint($request->get_param('captured_amount_paise')) : null;
    $inc_attempts   = (bool) $request->get_param('increment_attempts');
    $next_retry_sec = $request->get_param('next_retry_seconds');

    $set_clauses = ["status = %s", "updated_at = %s"];
    $params = [$to_status, $now];
    if ($to_status === 'paid') {
        $set_clauses[] = 'first_paid_at = COALESCE(first_paid_at, %s)';
        $params[] = $now;
    }
    if ($to_status === 'refund_pending' && $from_status && (
        !in_array($from_status, ['refund_pending', 'refund_failed', 'refund_escalated'], true) ||
        ($request->get_param('resume_refund_checks') === true && !$inc_attempts)
    )) {
        $set_clauses[] = 'attempts = 0';
    }
    if ($next_retry_sec !== null && is_numeric($next_retry_sec) && (int) $next_retry_sec > 0) {
        $set_clauses[] = 'next_retry_at = %s';
        $params[] = gmdate('Y-m-d H:i:s', time() + min(86400, (int) $next_retry_sec));
    } elseif (in_array($to_status, ['paid', 'order_created', 'refunded', 'amount_mismatch', 'refund_escalated', 'reconciliation_escalated'], true)) {
        $set_clauses[] = 'next_retry_at = NULL';
    }

    if ($rzp_payment_id !== null) {
        $set_clauses[] = "rzp_payment_id = %s";
        $params[] = $rzp_payment_id;
    }
    if ($wc_order_id !== null) {
        $set_clauses[] = "wc_order_id = %d";
        $params[] = $wc_order_id;
    }
    if ($refund_id !== null) {
        $set_clauses[] = "refund_id = %s";
        $params[] = $refund_id;
    }
    if ($to_status === 'order_created') {
        $set_clauses[] = "error_reason = NULL";
    } elseif ($error_reason !== null) {
        $set_clauses[] = "error_reason = %s";
        $params[] = $error_reason;
    }
    if ($captured_paise !== null) {
        $set_clauses[] = "captured_amount_paise = %d";
        $params[] = $captured_paise;
    }
    if ($inc_attempts) {
        $set_clauses[] = "attempts = attempts + 1";
        $set_clauses[] = "last_attempt_at = %s";
        $params[] = $now;
    }

    $sql = "UPDATE {$table} SET " . implode(", ", $set_clauses) . " WHERE rzp_order_id = %s";
    $params[] = $rzp_order_id;

    if (!empty($from_status)) {
        $sql .= " AND status = %s";
        $params[] = $from_status;
    }

    $updated = $wpdb->query($wpdb->prepare($sql, $params));

    return rest_ensure_response([
        'success' => true,
        'updated' => ($updated === 1),
    ]);
}

function mumbai_reconciliation_get_watermark(WP_REST_Request $request) {
    $watermark = get_option('mumbai_reconciler_watermark', '');
    return rest_ensure_response(['success' => true, 'watermark' => $watermark]);
}

function mumbai_reconciliation_set_watermark(WP_REST_Request $request) {
    $watermark = sanitize_text_field($request->get_param('watermark') ?? '');
    update_option('mumbai_reconciler_watermark', $watermark);
    return rest_ensure_response(['success' => true, 'watermark' => $watermark]);
}

function mumbai_payment_recovery_history_key($order_id) {
    return 'mumbai_payment_recovery_' . hash('sha256', $order_id);
}

function mumbai_payment_intent_recovery_audit(WP_REST_Request $request) {
    $order_id = (string) $request->get_param('rzp_order_id');
    $admin_id = absint($request->get_param('admin_id'));
    if (!$admin_id || !user_can($admin_id, 'manage_options') || !preg_match('/^order_[a-zA-Z0-9]{1,64}$/D', $order_id)) {
        return new WP_Error('invalid_recovery_action', 'Invalid recovery action.', ['status' => 403]);
    }
    $key = mumbai_payment_recovery_history_key($order_id);
    $history = (array) get_option($key, []);
    array_unshift($history, [
        'attempt_id' => wp_generate_uuid4(),
        'admin_id' => $admin_id,
        'attempted_at' => gmdate('Y-m-d H:i:s'),
    ]);
    if (!update_option($key, array_slice($history, 0, 10), false)) {
        return new WP_Error('recovery_audit_failed', 'Could not record the recovery attempt.', ['status' => 503]);
    }
    return rest_ensure_response(['success' => true]);
}

function mumbai_payment_intent_reconciliation_list(WP_REST_Request $request) {
    global $wpdb;
    mumbai_run_durable_payments_migration();
    $table = $wpdb->prefix . 'mumbai_payment_intents';
    if ($wpdb->get_var($wpdb->prepare('SHOW TABLES LIKE %s', $table)) !== $table) {
        return new WP_Error('durable_table_missing', 'Payment intents table is missing.', ['status' => 500]);
    }

    $limit = absint($request->get_param('limit') ?? 50);
    if ($limit <= 0 || $limit > 100) $limit = 50;
    $page = absint($request->get_param('page') ?? 1);
    if ($page <= 0) $page = 1;
    $cursor = sanitize_text_field($request->get_param('cursor') ?? '');

    $older_than_param = $request->get_param('older_than_minutes');
    $older_than_minutes = ($older_than_param !== null && $older_than_param !== '') ? absint($older_than_param) : 2;
    $cutoff = ($older_than_minutes > 0)
        ? gmdate('Y-m-d H:i:s', time() - ($older_than_minutes * MINUTE_IN_SECONDS))
        : gmdate('Y-m-d H:i:s', time() + 60);

    $created_older_than_param = $request->get_param('created_older_than_minutes');
    $created_older_than_minutes = ($created_older_than_param !== null && $created_older_than_param !== '')
        ? absint($created_older_than_param)
        : ($older_than_minutes === 0 ? 0 : 10);
    $created_cutoff = ($created_older_than_minutes > 0)
        ? gmdate('Y-m-d H:i:s', time() - ($created_older_than_minutes * MINUTE_IN_SECONDS))
        : gmdate('Y-m-d H:i:s', time() + 60);
    $status_group = sanitize_text_field($request->get_param('status_group') ?? '');

    if ($status_group === 'exceptions') {
        $params = [];
        $where = "status IN ('paid', 'refund_pending', 'refund_failed', 'quarantined', 'orphan_payment',
            'reconciliation_escalated', 'refund_escalated', 'amount_mismatch')";
    } elseif ($status_group === 'urgent') {
        $params = [$cutoff];
        $where = "status IN ('paid', 'refund_pending', 'refund_failed', 'quarantined', 'orphan_payment') AND updated_at < %s AND (next_retry_at IS NULL OR next_retry_at <= UTC_TIMESTAMP())";
    } elseif ($status_group === 'unpaid') {
        $params = [$created_cutoff];
        $where = "(status = 'created' OR (status IN ('cancelled', 'abandoned') AND created_at >= UTC_TIMESTAMP() - INTERVAL 7 DAY) OR (status = 'order_created' AND next_retry_at IS NOT NULL)) AND created_at < %s AND (next_retry_at IS NULL OR next_retry_at <= UTC_TIMESTAMP())";
    } else {
        $params = [$cutoff, $created_cutoff];
        $where = "((status IN ('paid', 'refund_pending', 'refund_failed', 'quarantined', 'orphan_payment') AND updated_at < %s)
            OR ((status = 'created' OR (status IN ('cancelled', 'abandoned') AND created_at >= UTC_TIMESTAMP() - INTERVAL 7 DAY) OR (status = 'order_created' AND next_retry_at IS NOT NULL)) AND created_at < %s))
            AND (next_retry_at IS NULL OR next_retry_at <= UTC_TIMESTAMP())";
    }

    $watermark_where = '';
    if ($cursor !== '') {
        $watermark_where = ' AND rzp_order_id > %s';
        $params[] = $cursor;
    }

    $columns = $status_group === 'exceptions'
        ? 'rzp_order_id, rzp_payment_id, wc_order_id, status, amount_paise AS amount_in_paise, captured_amount_paise, error_reason, first_paid_at, created_at, next_retry_at, last_attempt_at'
        : '*';
    $sql = "SELECT {$columns} FROM {$table} WHERE {$where}" . $watermark_where . " ORDER BY rzp_order_id ASC LIMIT %d";
    $params[] = $limit;

    $rows = $wpdb->get_results($wpdb->prepare($sql, $params), ARRAY_A);
    if ($wpdb->last_error || !is_array($rows)) {
        return new WP_Error('db_query_failed', 'Failed to query payment reconciliation list.', ['status' => 500]);
    }
    $count = count($rows);

    if ($status_group === 'exceptions') {
        if (function_exists('wp_prime_option_caches')) {
            wp_prime_option_caches(array_map(static function ($row) {
                return mumbai_payment_recovery_history_key($row['rzp_order_id']);
            }, $rows));
        }
        foreach ($rows as &$row) {
            $row['manual_recovery_history'] = get_option(mumbai_payment_recovery_history_key($row['rzp_order_id']), []);
        }
        unset($row);
        return rest_ensure_response([
            'success' => true,
            'status_group' => 'exceptions',
            'has_more' => ($count === $limit),
            'next_cursor' => $count ? $rows[$count - 1]['rzp_order_id'] : '',
            'intents' => $rows,
        ]);
    }

    $oldest_payment_age = $wpdb->get_var(
        "SELECT COALESCE(MAX(TIMESTAMPDIFF(SECOND, COALESCE(first_paid_at, created_at), UTC_TIMESTAMP())), 0)
         FROM {$table}
         WHERE status IN ('paid', 'quarantined', 'orphan_payment')"
    );
    $oldest_refund_age = $wpdb->get_var(
        "SELECT COALESCE(MAX(TIMESTAMPDIFF(SECOND, updated_at, UTC_TIMESTAMP())), 0)
         FROM {$table}
         WHERE status IN ('refund_pending', 'refund_failed')"
    );

    return rest_ensure_response([
        'success'   => true,
        'page'      => $page,
        'limit'     => $limit,
        'has_more'  => ($count === $limit),
        'next_cursor' => $count ? $rows[$count - 1]['rzp_order_id'] : '',
        'intents'   => $rows,
        'oldest_unresolved_payment_seconds' => $wpdb->last_error ? null : (int) $oldest_payment_age,
        'oldest_unresolved_refund_seconds'  => $wpdb->last_error ? null : (int) $oldest_refund_age,
    ]);
}

function mumbai_webhook_event_store(WP_REST_Request $request) {
    global $wpdb;
    mumbai_run_durable_payments_migration();
    $event_id     = sanitize_text_field($request->get_param('event_id'));
    $event_type   = sanitize_text_field($request->get_param('event_type'));
    $rzp_order_id = sanitize_text_field($request->get_param('rzp_order_id'));
    $rzp_payment_id = sanitize_text_field($request->get_param('rzp_payment_id'));
    $raw_payload  = $request->get_param('raw_payload');

    if (empty($event_id) || empty($event_type)) {
        return new WP_Error('missing_params', 'event_id and event_type are required.', ['status' => 400]);
    }

    $table = $wpdb->prefix . 'mumbai_webhook_events';
    $now = gmdate('Y-m-d H:i:s');
    $payload_str = is_string($raw_payload) ? $raw_payload : wp_json_encode($raw_payload);

    $inserted = $wpdb->query($wpdb->prepare(
        "INSERT IGNORE INTO {$table} (event_id, event_type, rzp_order_id, rzp_payment_id, raw_payload, status, created_at)
         VALUES (%s, %s, %s, %s, %s, 'stored', %s)",
        $event_id, $event_type, $rzp_order_id, $rzp_payment_id, $payload_str, $now
    ));

    if ($inserted === false) {
        return new WP_Error('db_insert_failed', 'Failed to insert webhook event into database.', ['status' => 500]);
    }
    if (in_array($event_type, ['refund.processed', 'payment.captured', 'order.paid'], true) &&
        get_option('mumbai_sales_reporting_schema_v1') && !mumbai_record_sales_payment_event($raw_payload, $now)) {
        // The durable inbox has accepted the event. Order processing can go
        // ahead and the existing replay path retries the reporting write.
        mumbai_log('Payment reporting projection will be retried for a stored webhook.');
    }

    return rest_ensure_response([
        'success'   => true,
        'is_new'    => ($inserted === 1),
        'event_id'  => $event_id,
    ]);
}

function mumbai_webhook_event_update_status(WP_REST_Request $request) {
    global $wpdb;
    mumbai_run_durable_payments_migration();
    $event_id = sanitize_text_field($request->get_param('event_id'));
    $status   = sanitize_text_field($request->get_param('status'));

    if (empty($event_id) || empty($status)) {
        return new WP_Error('missing_params', 'event_id and status are required.', ['status' => 400]);
    }

    $valid_statuses = ['stored', 'processed', 'orphan', 'failed', 'test_archived'];
    if (!in_array($status, $valid_statuses, true)) {
        return new WP_Error('invalid_status', 'Status must be one of stored, processed, orphan, failed, test_archived.', ['status' => 400]);
    }

    $table = $wpdb->prefix . 'mumbai_webhook_events';
    if ($status === 'processed' && get_option('mumbai_sales_reporting_schema_v1')) {
        $payment_event = $wpdb->get_row($wpdb->prepare(
            "SELECT raw_payload, created_at FROM {$table}
             WHERE event_id = %s AND event_type IN ('refund.processed', 'payment.captured', 'order.paid') AND status <> 'test_archived'",
            $event_id
        ), ARRAY_A);
        if ($wpdb->last_error || ($payment_event && !mumbai_record_sales_payment_event($payment_event['raw_payload'], $payment_event['created_at']))) {
            return new WP_Error('payment_reporting_write_failed', 'Payment reporting requires retry.', ['status' => 503]);
        }
    }
    $now = gmdate('Y-m-d H:i:s');
    $inc_attempts = (bool) $request->get_param('increment_attempts');
    $next_retry_sec = $request->get_param('next_retry_seconds');

    $set_clauses = ['status = %s', 'updated_at = %s'];
    $params = [$status, $now];
    if ($inc_attempts) {
        $set_clauses[] = 'attempts = attempts + 1';
    }
    if ($status === 'processed' || $status === 'failed') {
        $set_clauses[] = 'next_retry_at = NULL';
    } elseif ($next_retry_sec !== null && is_numeric($next_retry_sec) && (int) $next_retry_sec > 0) {
        $set_clauses[] = 'next_retry_at = %s';
        $params[] = gmdate('Y-m-d H:i:s', time() + min(86400, (int) $next_retry_sec));
    }
    $params[] = $event_id;

    $updated = $wpdb->query(
        $wpdb->prepare("UPDATE {$table} SET " . implode(', ', $set_clauses) . " WHERE event_id = %s", $params)
    );

    if ($updated === false) {
        return new WP_Error('db_query_failed', 'Failed to update webhook event.', ['status' => 500]);
    }
    if ($updated === 0) {
        $current = $wpdb->get_var($wpdb->prepare("SELECT status FROM {$table} WHERE event_id = %s", $event_id));
        if ($wpdb->last_error) {
            return new WP_Error('db_query_failed', 'Failed to verify webhook event.', ['status' => 500]);
        }
        if ($current !== $status && !$inc_attempts && $next_retry_sec === null) {
            return new WP_Error('webhook_event_not_updated', 'Webhook event was not updated.', ['status' => 404]);
        }
    }

    return rest_ensure_response([
        'success'  => true,
        'updated'  => true,
        'event_id' => $event_id,
        'status'   => $status,
    ]);
}

function mumbai_webhook_events_orphans(WP_REST_Request $request) {
    global $wpdb;
    mumbai_run_durable_payments_migration();
    $table = $wpdb->prefix . 'mumbai_webhook_events';
    if ($wpdb->get_var($wpdb->prepare('SHOW TABLES LIKE %s', $table)) !== $table) {
        return new WP_Error('durable_table_missing', 'Webhook events table is missing.', ['status' => 500]);
    }

    $limit = absint($request->get_param('limit') ?? 50);
    if ($limit <= 0 || $limit > 100) $limit = 50;
    $page = absint($request->get_param('page') ?? 1);
    if ($page <= 0) $page = 1;
    $offset = ($page - 1) * $limit;

    $refund_only = $request->get_param('refund_only') === 'true';
    $event_group = sanitize_text_field($request->get_param('event_group') ?? '');
    $where = "(status = 'orphan' OR (status = 'stored' AND created_at < UTC_TIMESTAMP() - INTERVAL 5 MINUTE))";
    if ($refund_only || $event_group === 'refund') {
        $where .= " AND event_type IN ('refund.processed', 'refund.failed') AND (next_retry_at IS NULL OR next_retry_at <= UTC_TIMESTAMP())";
    } elseif ($event_group === 'capture') {
        $where .= " AND event_type IN ('order.paid', 'payment.captured') AND (next_retry_at IS NULL OR next_retry_at <= UTC_TIMESTAMP())";
    }
    $total = $wpdb->get_var("SELECT COUNT(*) FROM {$table} WHERE {$where}");
    if ($wpdb->last_error || $total === null) {
        return new WP_Error('db_query_failed', 'Failed to count webhook events.', ['status' => 500]);
    }
    $oldest_age = $wpdb->get_var(
        "SELECT COALESCE(MAX(TIMESTAMPDIFF(SECOND, created_at, UTC_TIMESTAMP())), 0)
         FROM {$table}
         WHERE (status = 'orphan' OR (status = 'stored' AND created_at < UTC_TIMESTAMP() - INTERVAL 5 MINUTE))"
    );
    if ($wpdb->last_error || $oldest_age === null) {
        return new WP_Error('db_query_failed', 'Failed to inspect webhook event age.', ['status' => 500]);
    }

    $after_created_at = $request->get_param('after_created_at');
    $after_event_id = $request->get_param('after_event_id');
    $query_params = [];
    $use_cursor = $refund_only || $event_group === 'refund' || $event_group === 'capture';
    if ($use_cursor && ($after_created_at !== null || $after_event_id !== null)) {
        if (!is_string($after_created_at) || !preg_match('/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/', $after_created_at) || !is_string($after_event_id) || $after_event_id === '' || strlen($after_event_id) > 64) {
            return new WP_Error('invalid_cursor', 'Invalid webhook cursor.', ['status' => 400]);
        }
        $where .= ' AND (created_at > %s OR (created_at = %s AND event_id > %s))';
        $query_params = [$after_created_at, $after_created_at, $after_event_id];
        $offset = 0;
    }
    $order = $use_cursor ? 'created_at ASC, event_id ASC' : 'created_at DESC, event_id DESC';
    $query_params[] = $limit;
    $query_params[] = $offset;
    $rows = $wpdb->get_results(
        $wpdb->prepare("SELECT event_id, event_type, rzp_order_id, rzp_payment_id, raw_payload, status, attempts, next_retry_at, created_at, updated_at FROM {$table} WHERE {$where} ORDER BY {$order} LIMIT %d OFFSET %d", $query_params),
        ARRAY_A
    );
    if ($wpdb->last_error || !is_array($rows)) {
        return new WP_Error('db_query_failed', 'Failed to query webhook events.', ['status' => 500]);
    }
    $last = $use_cursor && count($rows) === $limit ? end($rows) : null;

    return rest_ensure_response([
        'success'  => true,
        'count'    => (int) $total,
        'oldest_unresolved_seconds' => (int) $oldest_age,
        'page'     => $page,
        'limit'    => $limit,
        'orphans'  => $rows,
        'next_cursor' => $last ? ['createdAt' => $last['created_at'], 'eventId' => $last['event_id']] : null,
    ]);
}

function mumbai_find_order_by_razorpay_order_id(WP_REST_Request $request) {
    global $wpdb;
    $rzp_order_id = sanitize_text_field($request->get_param('rzp_order_id'));
    if (empty($rzp_order_id)) {
        return new WP_Error('missing_params', 'rzp_order_id is required.', ['status' => 400]);
    }

    if (!function_exists('wc_get_orders')) {
        return new WP_Error('commerce_unavailable', 'WooCommerce order lookup unavailable.', ['status' => 503]);
    }

    $orders = wc_get_orders([
        'limit'      => 1,
        'meta_query' => [
            [
                'key'     => '_razorpay_order_id',
                'value'   => $rzp_order_id,
                'compare' => '=',
            ],
        ],
        'return'     => 'objects',
    ]);

    if ($wpdb->last_error) return new WP_Error('order_lookup_failed', 'Could not verify payment order.', ['status' => 503]);
    if (!empty($orders)) {
        $order = $orders[0];
        return rest_ensure_response([
            'success' => true,
            'order'   => [
                'id'             => $order->get_id(),
                'number'         => $order->get_order_number(),
                'customer_id'    => $order->get_customer_id(),
                'status'         => $order->get_status(),
                'currency'       => $order->get_currency(),
                'transaction_id' => $order->get_transaction_id(),
                'total'          => $order->get_total(),
                'date_paid'      => $order->get_date_paid() ? gmdate('c', $order->get_date_paid()->getTimestamp()) : null,
                'meta_data'      => [
                    ['key' => '_delivery_status', 'value' => (string) ($order->get_meta('_delivery_status', true) ?: '')],
                    ['key' => '_payment_verified_at', 'value' => (string) ($order->get_meta('_payment_verified_at', true) ?: '')],
                    ['key' => '_payment_partial_refund_hold', 'value' => (string) ($order->get_meta('_payment_partial_refund_hold', true) ?: '')],
                    ['key' => '_payment_amount_mismatch', 'value' => (string) ($order->get_meta('_payment_amount_mismatch', true) ?: '')],
                ],
            ],
        ]);
    }

    return rest_ensure_response(['success' => true, 'order' => null]);
}

function mumbai_payment_intent_delete(WP_REST_Request $request) {
    $rzp_order_id = sanitize_text_field($request->get_param('rzp_order_id'));
    if (empty($rzp_order_id)) {
        return new WP_Error('missing_params', 'rzp_order_id is required.', ['status' => 400]);
    }

    delete_transient('_mumbai_pay_' . $rzp_order_id);
    return rest_ensure_response(['success' => true]);
}

/** Serialize lookup + WooCommerce creation at the database connection itself.
 * This protects a retry even when the original Node lease expired or timed out.
 */
function mumbai_create_paid_order_once(WP_REST_Request $request) {
    global $wpdb;
    $payload = $request->get_json_params();
    $rzp_order_id = '';
    foreach (($payload['meta_data'] ?? []) as $meta) {
        if (($meta['key'] ?? '') === '_razorpay_order_id') $rzp_order_id = sanitize_text_field($meta['value']);
    }
    if (!$rzp_order_id || ($payload['payment_method'] ?? '') !== 'razorpay') {
        return new WP_Error('invalid_payment_order', 'Payment order identity required.', ['status' => 400]);
    }
    $key = hash('sha256', 'wc-order:' . $rzp_order_id);
    if ((int) $wpdb->get_var($wpdb->prepare('SELECT GET_LOCK(%s, 5)', $key)) !== 1) {
        return new WP_Error('order_in_progress', 'Payment order creation is in progress.', ['status' => 409]);
    }
    try {
        $orders = wc_get_orders([
            'limit'      => 1,
            'meta_query' => [
                [
                    'key'     => '_razorpay_order_id',
                    'value'   => $rzp_order_id,
                    'compare' => '=',
                ],
            ],
            'return'     => 'objects',
        ]);
        if ($wpdb->last_error) throw new RuntimeException('Could not verify existing payment order.');
        $controller = new WC_REST_Orders_Controller();
        if (!empty($orders)) {
            $read = new WP_REST_Request('GET');
            return $controller->prepare_object_for_response($orders[0], $read);
        }
        $create = new WP_REST_Request('POST');
        foreach ($payload as $name => $value) $create->set_param($name, $value);
        return $controller->create_item($create);
    } catch (Throwable $error) {
        return new WP_Error('payment_order_unavailable', $error->getMessage(), ['status' => 503]);
    } finally {
        $wpdb->get_var($wpdb->prepare('SELECT RELEASE_LOCK(%s)', $key));
    }
}

function mumbai_payment_intent_lock(WP_REST_Request $request) {
    global $wpdb;
    $rzp_order_id = sanitize_text_field($request->get_param('rzp_order_id'));
    $worker_id    = sanitize_text_field($request->get_param('worker_id') ?? 'worker');

    if (empty($rzp_order_id)) {
        return new WP_Error('missing_params', 'rzp_order_id is required.', ['status' => 400]);
    }

    $lock_key = hash('sha256', $rzp_order_id);
    $now = time();
    $table_name = $wpdb->prefix . 'mumbai_locks';

    mumbai_run_durable_payments_migration();

    // Attempt atomic INSERT (fails on duplicate primary key)
    $inserted = $wpdb->query($wpdb->prepare(
        "INSERT IGNORE INTO `{$table_name}` (`lock_key`, `worker_id`, `locked_at`) VALUES (%s, %s, %d)",
        $lock_key, $worker_id, $now
    ));
    if ($wpdb->last_error || $inserted === false) {
        return new WP_Error('lock_storage_unavailable', 'Lock storage unavailable.', ['status' => 503]);
    }

    $acquired = ($inserted === 1);
    if (!$acquired) {
        // Atomic stale lock recovery (worker timed out > 5 min)
        $stale = $wpdb->query($wpdb->prepare(
            "UPDATE `{$table_name}` SET `worker_id` = %s, `locked_at` = %d WHERE `lock_key` = %s AND (`worker_id` = %s OR `locked_at` < %d)",
            $worker_id, $now, $lock_key, $worker_id, $now - 300
        ));
        if ($wpdb->last_error || $stale === false) {
            return new WP_Error('lock_storage_unavailable', 'Lock storage unavailable.', ['status' => 503]);
        }
        if ($stale === 1) {
            $acquired = true;
        } else {
            $holder = $wpdb->get_var($wpdb->prepare(
                "SELECT worker_id FROM `{$table_name}` WHERE lock_key = %s AND locked_at >= %d",
                $lock_key, $now - 300
            ));
            if ($wpdb->last_error) {
                return new WP_Error('lock_storage_unavailable', 'Lock storage unavailable.', ['status' => 503]);
            }
            if ($holder === $worker_id) {
                $acquired = true;
            }
        }
    }

    return rest_ensure_response([
        'success'  => true,
        'acquired' => (bool) $acquired,
    ]);
}

function mumbai_payment_intent_unlock(WP_REST_Request $request) {
    global $wpdb;
    $rzp_order_id = sanitize_text_field($request->get_param('rzp_order_id'));
    $worker_id    = sanitize_text_field($request->get_param('worker_id'));
    if (empty($rzp_order_id)) {
        return new WP_Error('missing_params', 'rzp_order_id is required.', ['status' => 400]);
    }

    $lock_key = hash('sha256', $rzp_order_id);
    $table_name = $wpdb->prefix . 'mumbai_locks';
    if (!empty($worker_id)) {
        $now = time();
        // Delete only if owned by this worker or if the lock has exceeded 30s stale window
        $wpdb->query($wpdb->prepare(
            "DELETE FROM `{$table_name}` WHERE `lock_key` = %s AND `worker_id` = %s",
            $lock_key, $worker_id
        ));
    } else {
        $wpdb->delete($table_name, ['lock_key' => $lock_key]);
    }
    delete_option($lock_key);

    return rest_ensure_response(['success' => true]);
}

function mumbai_cart_clear(WP_REST_Request $request) {
    $user_id = absint($request->get_param('user_id') ?? 0);
    if (!$user_id) {
        return new WP_Error('invalid_cart_customer', 'A customer is required to clear the cart.', ['status' => 400]);
    }
    if (!class_exists('WC_Session_Handler')) {
        return new WP_Error('cart_service_unavailable', 'The cart service is unavailable.', ['status' => 503]);
    }

    $snapshot = $request->get_param('cart_snapshot');
    $rzp_order_id = sanitize_text_field($request->get_param('rzp_order_id') ?? '');
    if (!$rzp_order_id || !is_array($snapshot) || !$snapshot) {
        return rest_ensure_response(['success' => true, 'cleared' => false]);
    }
    $expected = [];
    foreach ($snapshot as $line) {
        $key = $line['key'] ?? '';
        $quantity = absint($line['quantity'] ?? 0);
        if (!is_string($key) || !$key || !$quantity || isset($expected[$key])) {
            return new WP_Error('invalid_cart_snapshot', 'The checkout cart snapshot is invalid.', ['status' => 400]);
        }
        $expected[$key] = $quantity;
    }
    ksort($expected);

    try {
        global $wpdb;
        $table = $wpdb->prefix . 'mumbai_payment_intents';
        $completed_checkout = $wpdb->get_row($wpdb->prepare(
            "SELECT created_at, checkout_payload FROM {$table} WHERE rzp_order_id = %s AND user_id = %d AND status = 'order_created'",
            $rzp_order_id, $user_id
        ), ARRAY_A);
        if ($wpdb->last_error) throw new \RuntimeException('Could not verify the completed checkout.');
        if (!$completed_checkout) return rest_ensure_response(['success' => true, 'cleared' => false]);
        $payload = json_decode($completed_checkout['checkout_payload'] ?? '', true);
        if (($payload['cart_revision'] ?? null) !== (string) get_user_meta($user_id, '_mumbai_cart_revision', true)) {
            return rest_ensure_response(['success' => true, 'cleared' => false]);
        }

        $other_checkout = $wpdb->get_var($wpdb->prepare(
            "SELECT rzp_order_id FROM {$table} WHERE user_id = %d AND created_at >= %s AND rzp_order_id <> %s LIMIT 1",
            $user_id, $completed_checkout['created_at'], $rzp_order_id
        ));
        if ($wpdb->last_error) throw new \RuntimeException('Could not check for a newer checkout.');
        if ($other_checkout) return rest_ensure_response(['success' => true, 'cleared' => false]);

        $session_handler = new WC_Session_Handler();
        // WooCommerce can restore this saved cart when the active session is missing.
        $saved_cart_key = '_woocommerce_persistent_cart_' . get_current_blog_id();
        $session = $session_handler->get_session($user_id, []);
        $saved_cart = get_user_meta($user_id, $saved_cart_key, true);
        $active_items = maybe_unserialize($session['cart'] ?? []);
        $saved_items = $saved_cart['cart'] ?? [];
        foreach ([$active_items, $saved_items] as $items) {
            if (!$items) continue;
            $current = [];
            foreach ($items as $key => $line) {
                $current[$key] = absint($line['quantity'] ?? 0);
            }
            ksort($current);
            if ($current !== $expected) {
                return rest_ensure_response(['success' => true, 'cleared' => false]);
            }
        }
        if (!delete_user_meta($user_id, $saved_cart_key) && metadata_exists('user', $user_id, $saved_cart_key)) {
            throw new \RuntimeException('Could not remove the persistent cart.');
        }

        $session_handler->delete_session($user_id);
        if ($wpdb->last_error) {
            throw new \RuntimeException('Could not remove the WooCommerce session.');
        }
    } catch (\Throwable $e) {
        mumbai_log("Warning: Failed to clear WooCommerce cart for customer {$user_id}: " . $e->getMessage());
        return new WP_Error('cart_clear_failed', 'The customer cart could not be cleared.', ['status' => 503]);
    }

    return rest_ensure_response(['success' => true, 'cleared' => true]);
}

