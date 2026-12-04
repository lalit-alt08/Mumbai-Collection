<?php
// Run in a disposable PHP container; this exercises the plugin functions without WordPress data.
const MUMBAI_SIGNUP_TERMS_VERSION = '2026-12-03';
class WP_REST_Request {
    public function __construct(private $user, private $params) {}
    public function get_header($key) { return $key === 'X-Mumbai-User-ID' ? $this->user : null; }
    public function get_param($key) { return $this->params[$key] ?? null; }
}
class WP_Error { public function __construct(public $code, public $message, public $data) {} }
function absint($value) { return abs((int) $value); }
function get_userdata($id) { return $id === 7 ? (object) ['ID' => 7] : false; }
$meta = [];
$fail_write = false;
function get_user_meta($id, $key, $single) { global $meta; return $meta[$id][$key] ?? ''; }
function add_user_meta($id, $key, $value, $unique) {
    global $meta, $fail_write;
    if ($fail_write || isset($meta[$id][$key])) return false;
    $meta[$id][$key] = $value;
    return true;
}
function check($condition, $message) { if (!$condition) { fwrite(STDERR, "$message\n"); exit(1); } }
$source = file_get_contents(__DIR__ . '/../mumbai-auth.php');
$start = strpos($source, 'function mumbai_checkout_terms_required(');
$end = strpos($source, 'function mumbai_sso(', $start);
check($start !== false && $end !== false, 'Terms functions missing');
eval(substr($source, $start, $end - $start));

check(!mumbai_checkout_terms_required(7), 'Legacy account must not be blocked');
$meta[7]['_mumbai_checkout_terms_pending'] = '1';
check(mumbai_checkout_terms_required(7), 'New deferred Google account must be blocked');
$request = new WP_REST_Request(7, ['accepted' => false, 'terms_version' => MUMBAI_SIGNUP_TERMS_VERSION]);
check(mumbai_accept_checkout_terms($request) instanceof WP_Error, 'Unchecked terms must be rejected');
$request = new WP_REST_Request(7, ['accepted' => true, 'terms_version' => 'old']);
check(mumbai_accept_checkout_terms($request) instanceof WP_Error, 'Wrong version must be rejected');
$request = new WP_REST_Request(7, ['accepted' => true, 'terms_version' => MUMBAI_SIGNUP_TERMS_VERSION]);
$fail_write = true;
check(mumbai_accept_checkout_terms($request) instanceof WP_Error, 'Failed write must be rejected');
check(mumbai_checkout_terms_required(7), 'Failed write must not unlock checkout');
$fail_write = false;
check(mumbai_accept_checkout_terms($request)['success'] === true, 'Acceptance should be saved');
check(!mumbai_checkout_terms_required(7), 'Saved acceptance should unlock checkout');
check(mumbai_accept_checkout_terms($request)['success'] === true, 'Repeated request should be safe');
echo "Checkout terms PHP checks passed\n";
