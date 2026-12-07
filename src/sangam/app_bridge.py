APP_BRIDGE_SCRIPT = r"""<script>
(() => {
'use strict';
if (window.sangamApp) return;
const pending = new Map();
window.addEventListener('message', (event) => {
  if (event.source !== window.parent) return;
  const data = event.data;
  if (!data || data.version !== 1 || data.type !== 'sangam.appBridge/result') return;
  const item = pending.get(data.requestId);
  if (!item) return;
  pending.delete(data.requestId);
  window.clearTimeout(item.timeout);
  if (data.ok) {
    item.resolve(data.response);
    return;
  }
  const fallback = 'Mini-app invocation failed.';
  const err = new Error(data.error && data.error.message ? data.error.message : fallback);
  if (data.error && data.error.code) err.code = data.error.code;
  item.reject(err);
});
window.sangamApp = {
  invoke(input) {
    if (!window.parent || window.parent === window) {
      return Promise.reject(new Error('Sangam app bridge is unavailable.'));
    }
    return new Promise((resolve, reject) => {
      const requestId = crypto.randomUUID();
      const timeout = window.setTimeout(() => {
        pending.delete(requestId);
        reject(new Error('Mini-app invocation timed out.'));
      }, 40000);
      pending.set(requestId, {resolve, reject, timeout});
      window.parent.postMessage({
        type: 'sangam.appBridge/invoke',
        version: 1,
        requestId,
        input
      }, '*');
    });
  }
};
})();
</script>"""
