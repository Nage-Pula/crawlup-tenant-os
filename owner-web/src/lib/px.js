// Gainsight PX tag. Loaded only when VITE_PX_KEY is set (the build or .env.local), so a build without a key sends nothing.
// Every call is safe when the tag is blocked (ad blocker, offline). Only public ids and the role and plan are sent to PX: never a
// name, phone number or email.
const KEY = import.meta.env.VITE_PX_KEY || '';
let loaded = false;
let identified = null;

export function loadPx() {
  if (!KEY || loaded || typeof window === 'undefined') return;
  loaded = true;
  (function load(n, t, a, e) {
    const i = 'aptrinsic';
    n[i] = n[i] || function px() { (n[i].q = n[i].q || []).push(arguments); };
    n[i].p = e;
    const r = t.createElement('script');
    r.async = true;
    r.src = `${a}?a=${e}`;
    const c = t.getElementsByTagName('script')[0];
    c.parentNode.insertBefore(r, c);
  }(window, document, 'https://web-sdk.aptrinsic.com/api/aptrinsic.js', KEY));
}

export function px(...args) {
  try {
    if (typeof window !== 'undefined' && typeof window.aptrinsic === 'function') window.aptrinsic(...args);
  } catch {
    /* the tag must never break the app */
  }
}

export function pxIdentify(user, account) {
  if (!KEY || !user || !account) return;
  identified = { user: user.public_id, account: account.public_id, role: user.role, plan: account.plan || null };
  px('identify', { id: user.public_id, role: user.role }, { id: account.public_id, ...(account.plan ? { plan: account.plan } : {}) });
}

export function pxReset() {
  identified = null;
  if (KEY) px('reset');
}

export function pxStatus() {
  return {
    enabled: Boolean(KEY),
    tag_key: KEY || '(not set: add VITE_PX_KEY)',
    script_requested: loaded,
    sdk_ready: typeof window !== 'undefined' && typeof window.aptrinsic === 'function' && Boolean(window.aptrinsic.init || window.aptrinsic.v),
    identified,
  };
}
