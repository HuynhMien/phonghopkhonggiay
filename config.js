// Tự động nhận diện origin khi chạy qua Reverse Proxy / VPS / Tunnel,
// và giữ fallback Google Apps Script khi mở từ GitHub Pages hoặc file cục bộ.
(function () {
  const FALLBACK_GAS_URL = 'https://script.google.com/macros/s/AKfycbw4vNHdLxDoPJQwcm7huaCe_gri6nq4XhPJAWXGl4lP_lkEvkFEPPh-xf2OSS1DAzQv/exec';
  const isLocalOrGithub =
    window.location.protocol === 'file:' ||
    window.location.hostname.includes('github.io') ||
    window.location.hostname === '127.0.0.1' ||
    window.location.hostname === 'localhost';

  const baseOrigin = isLocalOrGithub ? FALLBACK_GAS_URL : window.location.origin;

  window.ECABINET_CONFIG = {
    APPS_SCRIPT_URL: baseOrigin,
    API_BASE_URL: baseOrigin,
    POLL_INTERVAL_MS: 15000
  };
})();
