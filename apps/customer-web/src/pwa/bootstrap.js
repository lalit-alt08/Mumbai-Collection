/* Small same-origin bootstrap. No service worker or API response caching. */
(function () {
  var font = document.querySelector('[data-store-font]');
  if (font) {
    font.addEventListener('load', function () { font.media = 'all'; });
    if (font.sheet) font.media = 'all';
  }
  var retry = document.getElementById('mc-boot-retry');
  var bootTimer = setTimeout(function () {
    if (retry && document.getElementById('mc-boot')) retry.hidden = false;
  }, 15000);
  if (retry) retry.addEventListener('click', function () { window.location.reload(); });

  var isAppleStandalone = window.navigator.standalone === true;
  if (isAppleStandalone) {
    document.documentElement.classList.add('is-apple-standalone');
    var viewport = document.querySelector('meta[name="viewport"]');
    if (viewport) viewport.content = viewport.content.replace('viewport-fit=cover', 'viewport-fit=auto');
  }
  var isStandalone = isAppleStandalone ||
    (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
  if (isStandalone) document.documentElement.classList.add('is-standalone');

  var pendingPwaUpdate = false;
  var inFlight = false;
  var lastCheckAt = null;
  var readyAt = null;
  var CHECK_COOLDOWN = 300000;
  var SENSITIVE_PWA_ROUTES = [
    '/checkout', '/cart', '/account', '/profile-setup', '/order-success',
    '/reset-password', '/profile', '/addresses', '/orders', '/track-order',
    '/login', '/register', '/forgot-password'
  ];
  var isSafeForPwaReload = function () {
    var path = (window.location.pathname || '/').toLowerCase();
    for (var i = 0; i < SENSITIVE_PWA_ROUTES.length; i++) {
      if (path === SENSITIVE_PWA_ROUTES[i] || path.indexOf(SENSITIVE_PWA_ROUTES[i] + '/') === 0) return false;
    }
    var browse = path === '/' || /^\/(categories|category|product|products|search|favorites)(\/|$)/.test(path);
    if (!browse || document.visibilityState === 'hidden' || window.navigator.onLine === false) return false;
    var active = document.activeElement;
    if (active && (/^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName) || active.isContentEditable)) return false;
    return !document.querySelector('[role="dialog"], [aria-modal="true"], [data-pwa-busy="true"]');
  };
  var applyPendingPwaReload = function () {
    if (pendingPwaUpdate && isSafeForPwaReload()) {
      pendingPwaUpdate = false;
      window.location.reload();
    }
  };
  var checkPwaFreshness = function () {
    if (!isStandalone || readyAt === null || Date.now() - readyAt < 10000 ||
        document.visibilityState === 'hidden' || window.navigator.onLine === false) return;
    if (pendingPwaUpdate) { applyPendingPwaReload(); return; }
    if (inFlight || (lastCheckAt !== null && Date.now() - lastCheckAt < CHECK_COOLDOWN)) return;
    inFlight = true;
    lastCheckAt = Date.now();
    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    var deadline = setTimeout(function () { if (controller) controller.abort(); }, 8000);
    fetch('/index.html', { cache: 'no-store', signal: controller ? controller.signal : undefined })
      .then(function (res) { return res.ok ? res.text() : ''; })
      .then(function (html) {
        var script = document.querySelector('script[src*="/assets/index-"]');
        var filename = script && script.src && script.src.split('/').pop();
        if (filename && html.indexOf('/assets/index-') !== -1 && html.indexOf(filename) === -1) {
          pendingPwaUpdate = true;
          applyPendingPwaReload();
        }
      })
      .catch(function () {})
      .finally(function () { clearTimeout(deadline); inFlight = false; });
  };
  var onReady = function () {
    clearTimeout(bootTimer);
    if (readyAt !== null) return;
    readyAt = Date.now();
    if (isStandalone) setTimeout(checkPwaFreshness, 10000);
  };
  window.addEventListener('mc-app-ready', onReady);
  if (document.documentElement.dataset.appReady === 'true') onReady();
  if (isStandalone) {
    var push = window.history.pushState;
    window.history.pushState = function () {
      var result = push.apply(this, arguments);
      setTimeout(applyPendingPwaReload, 0);
      return result;
    };
    window.addEventListener('popstate', function () { setTimeout(applyPendingPwaReload, 0); });
    document.addEventListener('visibilitychange', checkPwaFreshness);
    window.addEventListener('pageshow', function (event) { if (event.persisted) checkPwaFreshness(); });
  }
})();
