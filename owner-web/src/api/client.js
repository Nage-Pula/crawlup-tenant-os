import { reportApiFailure } from '../lib/apiReport.js';
import { AuthStore } from '../state/authStore.js';

export const API_BASE = import.meta.env.DEV
  ? ''
  : (import.meta.env.VITE_API_BASE_URL || 'http://localhost:4000').replace(/\/+$/, '');

let unauthorizedHandler = null;
let debugHook = null;

// debug.js registers itself here (it imports this file, so this file must not import it).
export function setDebugHook(fn) { debugHook = fn; }

export function setUnauthorizedHandler(fn) {
  unauthorizedHandler = fn;
}

// The token lives in AuthStore (memory + localStorage). These three keep the old import names working for the callers that only need
// the token (debug, tracker, platform support start/end).
export const getToken = () => AuthStore.getToken();
export const setToken = (token) => AuthStore.setToken(token);
export const clearToken = () => AuthStore.clear();

// While the person keeps using the app the server sends a fresh token (X-Refreshed-Token) on any 2xx answer. It is adopted only when the
// request was sent with the token the store still holds, so a late answer to an old request can never put an older session back.
// The claims of a token, or null. Not a check of the signature (the server does that): only used to refuse an old or expired token.
function claimsOf(token) {
  try {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(part + '='.repeat((4 - (part.length % 4)) % 4)));
  } catch { return null; }
}

// A refreshed token is kept only when it is newer than the one in use and not yet expired. A replayed header (a cached answer) carries an
// old token: adopting it would replace a good session with a dead one.
function isNewerLiveToken(fresh, current) {
  const f = claimsOf(fresh);
  const c = claimsOf(current);
  if (!f || !c || !Number.isFinite(f.iat) || !Number.isFinite(f.exp)) return false;
  return f.iat >= c.iat && f.exp > Math.floor(Date.now() / 1000);
}

function adoptRefreshedToken(res, sent) {
  const fresh = res.headers.get('X-Refreshed-Token');
  if (fresh && sent && AuthStore.getToken() === sent && isNewerLiveToken(fresh, sent)) {
    AuthStore.setToken(fresh);
    if (debugHook) debugHook('session extended: a fresh token was stored');
  }
}

// ---- Smart 401 handling -------------------------------------------------------------------------------------------------------
// A 401 never logs anyone out by itself. The rules:
//  1. A 401 for a request sent with a token that is no longer the current one (a call from before the sign in finished) is ignored: the
//     request is sent once more with the current token, and nothing is wiped.
//  2. A 401 for the current token starts ONE silent refresh (POST /auth/refresh) shared by every request that fails meanwhile.
//     Requests started while it runs wait for it. On success the failed requests are sent again with the new token.
//  3. Only a 401 from the refresh itself ends the session. A refresh that fails any other way (network, 5xx) leaves the session alone.
let refreshing = null;

function refreshOnce(staleToken) {
  if (!refreshing) {
    refreshing = (async () => {
      let res;
      try {
        res = await fetch(`${API_BASE}/api/v1/auth/refresh`, { method: 'POST', headers: { Accept: 'application/json', Authorization: `Bearer ${staleToken}` }, credentials: 'same-origin' });
      } catch {
        return 'unreachable';
      }
      if (res.status === 401) return 'rejected';
      if (!res.ok) return 'failed';
      try {
        const data = await res.json();
        if (!data || !data.token) return 'failed';
        // The session may have changed while this ran (a new sign in): only a refresh of the token that asked for it is kept.
        if (AuthStore.getToken() === staleToken) AuthStore.setToken(data.token);
        return 'ok';
      } catch {
        return 'failed';
      }
    })().finally(() => { refreshing = null; });
  }
  return refreshing;
}

function endSession() {
  AuthStore.clear();
  if (unauthorizedHandler) unauthorizedHandler();
}

// One fetch with the session token read at this moment. Returns the Response (any status). `build` makes the init for a given token.
async function authedFetch(url, build, useAuth) {
  if (useAuth && refreshing) await refreshing;
  let sent = useAuth ? AuthStore.getToken() : null;
  let res = await fetch(url, build(sent));
  if (useAuth && res.ok) adoptRefreshedToken(res, sent);
  if (res.status !== 401 || !useAuth || !sent) return res;

  const current = AuthStore.getToken();
  if (current !== sent) {
    // Rule 1: stale token. Try again with the current one if there is one, never wipe anything.
    if (!current) return res;
    sent = current;
    res = await fetch(url, build(sent));
    if (res.ok) adoptRefreshedToken(res, sent);
    return res;
  }

  // Rule 2 and 3.
  const outcome = await refreshOnce(sent);
  if (outcome === 'rejected') {
    if (AuthStore.getToken() === sent) endSession();
    return res;
  }
  if (outcome !== 'ok') return res;
  const next = AuthStore.getToken();
  if (!next || next === sent) return res;
  res = await fetch(url, build(next));
  if (res.ok) adoptRefreshedToken(res, next);
  return res;
}

// opts.auth defaults to true. Login calls pass auth:false so a wrong code (401) never logs anyone out.
// opts.cookies:true sends and accepts cookies (the trusted device cookie, HttpOnly, path /api/v1/auth) on calls without a token.
export async function request(method, path, { body, auth = true, cookies = false } = {}) {
  // A FormData body (a screenshot upload) is sent as it is: the browser adds the multipart type and its boundary.
  const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
  const build = (token) => {
    const headers = { Accept: 'application/json' };
    if (body !== undefined && !isForm) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = `Bearer ${token}`;
    return {
      method,
      headers,
      // Calls without a login (the public pay page) never send cookies either.
      cache: 'no-store',
      credentials: cookies ? 'include' : auth ? 'same-origin' : 'omit',
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
    };
  };

  let res;
  try {
    res = await authedFetch(`${API_BASE}/api/v1${path}`, build, auth);
  } catch {
    throw { status: 0, message: 'Cannot reach the server. Check your connection and try again.', body: null };
  }

  let data = null;
  const text = await res.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  if (!res.ok) {
    if (debugHook) debugHook(`${method} ${path} failed`, res.status, data && data.error);
    reportApiFailure({ method, path, status: res.status, requestId: res.headers.get('X-Request-Id'), hadToken: auth && Boolean(AuthStore.getToken()) });
    // A create refused by the plan limit: the upgrade modal (PlanLimitModal) listens for this.
    if (res.status === 403 && data && data.code === 'PLAN_LIMIT_REACHED' && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('crawlup:plan-limit', { detail: { used: data.used, limit: data.limit, plan: data.plan } }));
    }
    throw {
      status: res.status,
      message: res.status === 429 ? 'Too many requests. Please wait a minute and try again.' : (data && data.error) || `Request failed (${res.status})`,
      body: data,
    };
  }
  return data;
}

const bearerInit = (token) => ({ cache: 'no-store', headers: token ? { Authorization: `Bearer ${token}` } : {} });

export const get = (path, opts) => request('GET', path, opts);
export const post = (path, body, opts) => request('POST', path, { ...opts, body });
export const patch = (path, body, opts) => request('PATCH', path, { ...opts, body });
export const put = (path, body, opts) => request('PUT', path, { ...opts, body });
export const del = (path, opts) => request('DELETE', path, opts);

// An authenticated file (a payment screenshot) as a Blob. The picture is never reachable by a plain URL, so an <img src> can not
// load it: it is fetched with the login and shown through URL.createObjectURL.
export async function getBlob(path) {
  let res;
  try {
    res = await authedFetch(`${API_BASE}/api/v1${path}`, bearerInit, true);
  } catch {
    throw { status: 0, message: 'Cannot reach the server. Check your connection and try again.', body: null };
  }
  if (!res.ok) {
    reportApiFailure({ method: 'GET', path, status: res.status, requestId: res.headers.get('X-Request-Id'), hadToken: Boolean(AuthStore.getToken()) });
    throw { status: res.status, message: res.status === 404 ? 'There is no screenshot.' : `Request failed (${res.status})`, body: null };
  }
  return res.blob();
}

// A file the server builds (a template, a result, an errors list) saved through the browser. It needs the login, so it is fetched with
// the token and handed to a temporary link, never opened by a plain URL.
export async function downloadFile(path, fallbackName = 'download') {
  let res;
  try {
    res = await authedFetch(`${API_BASE}/api/v1${path}`, bearerInit, true);
  } catch {
    throw { status: 0, message: 'Cannot reach the server. Check your connection and try again.', body: null };
  }
  if (!res.ok) {
    reportApiFailure({ method: 'GET', path, status: res.status, requestId: res.headers.get('X-Request-Id'), hadToken: Boolean(AuthStore.getToken()) });
    let message = `Request failed (${res.status})`;
    try { message = (await res.json()).error || message; } catch { /* not json */ }
    throw { status: res.status, message, body: null };
  }
  const blob = await res.blob();
  const match = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '');
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = match ? match[1] : fallbackName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
