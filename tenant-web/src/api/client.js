import { reportApiFailure } from '../lib/apiReport.js';

const TOKEN_KEY = 'crawlup_tenant_token';

// The API the app talks to. In development the Vite proxy forwards /api, in a build VITE_API_BASE_URL decides (default: the same origin, https://tenant.crawlup.in).
export const API_BASE = import.meta.env.DEV
  ? ''
  : (import.meta.env.VITE_API_BASE_URL || 'https://tenant.crawlup.in').replace(/\/+$/, '');

let unauthorizedHandler = null;

// The stay the renter picked in the header switcher. Every call carries it as X-Tenancy-Id, so Home, Room, Payments, Bills and Requests answer for that stay
// (a screen can still pass ?tenancy_id, which wins). The server checks it is one of THEIR stays: any other id is the same 404.
let activeTenancy = null;
export function setActiveTenancy(id) { activeTenancy = id || null; }
export function setUnauthorizedHandler(fn) { unauthorizedHandler = fn; }

// localStorage keeps the sign in over a reload. If the browser refuses storage (private mode, an in-app browser) the token is also held in
// memory, so a login still carries its token on every call until the tab closes.
let memToken = null;
let storageOk = true;
export function getToken() {
  if (storageOk) { try { return localStorage.getItem(TOKEN_KEY); } catch { storageOk = false; } }
  return memToken;
}
export function setToken(token) {
  memToken = token;
  try { localStorage.setItem(TOKEN_KEY, token); storageOk = localStorage.getItem(TOKEN_KEY) === token; } catch { storageOk = false; }
}
export function clearToken() {
  memToken = null;
  try { localStorage.removeItem(TOKEN_KEY); } catch { /* storage unavailable */ }
}

// While the person keeps using the app the server sends a fresh token (X-Refreshed-Token).
function claimsOf(token) {
  try {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(part + '='.repeat((4 - (part.length % 4)) % 4)));
  } catch { return null; }
}

// Kept only when newer than the token in use and not expired: a replayed header (a cached answer) carries an old token, and adopting it
// would replace a good session with a dead one.
function isNewerLiveToken(fresh, current) {
  const f = claimsOf(fresh);
  const c = claimsOf(current);
  if (!f || !c || !Number.isFinite(f.iat) || !Number.isFinite(f.exp)) return false;
  return f.iat >= c.iat && f.exp > Math.floor(Date.now() / 1000);
}

function adoptRefreshedToken(res, sent) {
  const fresh = res.headers.get('X-Refreshed-Token');
  if (fresh && sent && getToken() === sent && isNewerLiveToken(fresh, sent)) setToken(fresh);
}

// Too many requests (429) is a pause, not a failure of the session: nothing is wiped and nothing is retried straight away.
export const TOO_MANY_MESSAGE = 'Too many requests. Please wait a minute and try again.';

// auth:false for the sign in calls (a wrong code, 401, must never sign anyone out). cookies:true sends the trusted device cookie.
export async function request(method, path, { body, auth = true, cookies = false } = {}) {
  const headers = { Accept: 'application/json' };
  const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
  if (body !== undefined && !isForm) headers['Content-Type'] = 'application/json';
  const token = auth ? getToken() : null;
  if (token) headers.Authorization = `Bearer ${token}`;
  if (token && activeTenancy && path.startsWith('/me/')) headers['X-Tenancy-Id'] = activeTenancy;
  let res;
  try {
    res = await fetch(`${API_BASE}/api/v1${path}`, {
      method, headers, cache: 'no-store', credentials: cookies ? 'include' : 'omit',
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
      // A call that never answers (a stalled connection) must end in an error with a Try again button, not an empty screen. Uploads get longer.
      ...(typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? { signal: AbortSignal.timeout(isForm ? 60000 : 20000) } : {}),
    });
  } catch (err) {
    const slow = err && (err.name === 'TimeoutError' || err.name === 'AbortError');
    throw { status: 0, message: slow ? 'The server is taking too long. Check your connection and try again.' : 'Cannot reach the server. Check your connection and try again.', body: null };
  }
  adoptRefreshedToken(res, token);
  let data = null;
  const text = await res.text();
  if (text) { try { data = JSON.parse(text); } catch { data = null; } }
  if (!res.ok) {
    reportApiFailure({ method, path, status: res.status, requestId: res.headers.get('X-Request-Id'), hadToken: Boolean(token) });
    if (res.status === 401 && token) { clearToken(); if (unauthorizedHandler) unauthorizedHandler(); }
    throw { status: res.status, code: data && data.code, message: res.status === 429 ? TOO_MANY_MESSAGE : (data && data.error) || `Request failed (${res.status})`, body: data };
  }
  return data;
}

export const get = (path, opts) => request('GET', path, opts);
export const post = (path, body, opts) => request('POST', path, { ...opts, body });
export const patch = (path, body, opts) => request('PATCH', path, { ...opts, body });
export const put = (path, body, opts) => request('PUT', path, { ...opts, body });

// A picture that needs the login (a bill photo, a request photo) as a Blob for URL.createObjectURL.
export async function getBlob(path) {
  const token = getToken();
  let res;
  try { res = await fetch(`${API_BASE}/api/v1${path}`, { cache: 'no-store', headers: token ? { Authorization: `Bearer ${token}` } : {} }); } catch {
    throw { status: 0, message: 'Cannot reach the server. Check your connection and try again.', body: null };
  }
  if (!res.ok) {
    reportApiFailure({ method: 'GET', path, status: res.status, requestId: res.headers.get('X-Request-Id'), hadToken: Boolean(token) });
    if (res.status === 401 && token) { clearToken(); if (unauthorizedHandler) unauthorizedHandler(); }
    throw { status: res.status, message: res.status === 404 ? 'Not available.' : `Request failed (${res.status})`, body: null };
  }
  return res.blob();
}

export function qs(params = {}) {
  const parts = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
  return parts.length > 0 ? `?${parts.join('&')}` : '';
}
