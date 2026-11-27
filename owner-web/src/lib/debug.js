import { API_BASE, getToken, setDebugHook } from '../api/client.js';
import { APP_VERSION } from './appInfo.js';
import { isStandalone } from './pwa.js';
import { pxStatus } from './px.js';

// Debug mode, in the browser console. Turn it on with   localStorage.setItem('apt.debug', 'true')   and reload (or open any page with
// ?apt.debug=1). Turn it off with   localStorage.removeItem('apt.debug').   It prints the app's settings, the sign in session (when it ends,
// never the token itself), the PX tag state, and then logs token refreshes and failed calls as they happen. Nothing is sent anywhere.
const KEY = 'apt.debug';

export function debugEnabled() {
  try {
    if (new URLSearchParams(window.location.search).has(KEY)) return true;
    const v = window.localStorage.getItem(KEY);
    return v !== null && !['', 'false', '0', 'off'].includes(String(v).toLowerCase());
  } catch {
    return false;
  }
}

function sessionInfo() {
  const token = getToken();
  if (!token) return { signedIn: false };
  try {
    const p = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    const now = Math.floor(Date.now() / 1000);
    return {
      signedIn: true,
      role: p.role,
      user: p.sub,
      account: p.apub,
      support_view: p.imp !== undefined,
      signed_in_at: p.ls ? new Date(p.ls * 1000).toISOString() : null,
      token_issued: new Date(p.iat * 1000).toISOString(),
      token_expires: new Date(p.exp * 1000).toISOString(),
      minutes_left: Math.max(0, Math.round((p.exp - now) / 60)),
    };
  } catch {
    return { signedIn: true, unreadable: true };
  }
}

export function debugConfig() {
  const env = import.meta.env;
  return {
    app: 'CrawlUP owner web',
    version: APP_VERSION,
    mode: env.MODE,
    dev_server: Boolean(env.DEV),
    base_path: env.BASE_URL,
    api_base: API_BASE || '(same origin, proxied)',
    installed_app: isStandalone(),
    online: typeof navigator !== 'undefined' ? navigator.onLine : null,
    service_worker: typeof navigator !== 'undefined' && 'serviceWorker' in navigator ? Boolean(navigator.serviceWorker.controller) : false,
    page: window.location.pathname,
    px: pxStatus(),
    session: sessionInfo(),
  };
}

export function printDebug() {
  const c = debugConfig();
  /* eslint-disable no-console */
  console.groupCollapsed('%cCrawlUP debug', 'background:#0F2A6B;color:#fff;padding:2px 8px;border-radius:4px');
  console.table({ ...c, px: undefined, session: undefined });
  console.log('PX', c.px);
  console.log('Session', c.session);
  console.log('Turn off: localStorage.removeItem("apt.debug"). Print again: crawlupDebug()');
  console.groupEnd();
  /* eslint-enable no-console */
  return c;
}

// A line in the console, only while debug mode is on.
export function dlog(...args) {
  // eslint-disable-next-line no-console
  if (debugEnabled()) console.log('%c[crawlup]', 'color:#F97316;font-weight:600', ...args);
}

export function initDebug() {
  window.crawlupDebug = printDebug;
  setDebugHook((...args) => dlog(...args));
  if (debugEnabled()) printDebug();
}
