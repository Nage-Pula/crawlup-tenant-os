const TOKEN_KEY = 'crawlup_token';

export const API_BASE = import.meta.env.DEV
  ? ''
  : (import.meta.env.VITE_API_BASE_URL || 'http://localhost:4000').replace(/\/+$/, '');

let unauthorizedHandler = null;
let debugHook = null;

// debug.js registers itself here (it imports this file, so this file must not import it).
export function setDebugHook(fn) { debugHook = fn; }

// While the person keeps using the app the server sends a fresh token (X-Refreshed-Token), so the sign in carries on without asking
// for the authenticator code again. Support (read only) sessions never get one.
function adoptRefreshedToken(res, sent) {
  const fresh = res.headers.get('X-Refreshed-Token');
  if (fresh && sent && getToken() === sent) {
    setToken(fresh);
    if (debugHook) debugHook('session extended: a fresh token was stored');
  }
}

export function setUnauthorizedHandler(fn) {
  unauthorizedHandler = fn;
}

export function getToken() {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token) {
  try {
    localStorage.setItem(TOKEN_KEY, token);
  } catch {
    /* storage unavailable */
  }
}

export function clearToken() {
  try {
    localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* storage unavailable */
  }
}

// opts.auth defaults to true. Login calls pass auth:false so a wrong code (401) never logs anyone out.
// opts.cookies:true sends and accepts cookies (the trusted device cookie, HttpOnly, path /api/v1/auth) on calls without a token.
export async function request(method, path, { body, auth = true, cookies = false } = {}) {
  const headers = { Accept: 'application/json' };
  // A FormData body (a screenshot upload) is sent as it is: the browser adds the multipart type and its boundary.
  const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
  if (body !== undefined && !isForm) headers['Content-Type'] = 'application/json';
  const token = auth ? getToken() : null;
  if (token) headers.Authorization = `Bearer ${token}`;

  let res;
  try {
    res = await fetch(`${API_BASE}/api/v1${path}`, {
      method,
      headers,
      // Calls without a login (the public pay page) never send cookies either.
      credentials: cookies ? 'include' : auth ? 'same-origin' : 'omit',
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
    });
  } catch {
    throw { status: 0, message: 'Cannot reach the server. Check your connection and try again.', body: null };
  }

  let data = null;
  adoptRefreshedToken(res, token);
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
    if (res.status === 401 && token) {
      clearToken();
      if (unauthorizedHandler) unauthorizedHandler();
    }
    // A create refused by the plan limit: the upgrade modal (PlanLimitModal) listens for this.
    if (res.status === 403 && data && data.code === 'PLAN_LIMIT_REACHED' && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('crawlup:plan-limit', { detail: { used: data.used, limit: data.limit, plan: data.plan } }));
    }
    throw {
      status: res.status,
      message: (data && data.error) || `Request failed (${res.status})`,
      body: data,
    };
  }
  return data;
}

export const get = (path, opts) => request('GET', path, opts);
export const post = (path, body, opts) => request('POST', path, { ...opts, body });
export const patch = (path, body, opts) => request('PATCH', path, { ...opts, body });
export const put = (path, body, opts) => request('PUT', path, { ...opts, body });
export const del = (path, opts) => request('DELETE', path, opts);

// An authenticated file (a payment screenshot) as a Blob. The picture is never reachable by a plain URL, so an <img src> can not
// load it: it is fetched with the login and shown through URL.createObjectURL.
export async function getBlob(path) {
  const token = getToken();
  let res;
  try {
    res = await fetch(`${API_BASE}/api/v1${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  } catch {
    throw { status: 0, message: 'Cannot reach the server. Check your connection and try again.', body: null };
  }
  if (!res.ok) {
    if (res.status === 401 && token) {
      clearToken();
      if (unauthorizedHandler) unauthorizedHandler();
    }
    throw { status: res.status, message: res.status === 404 ? 'There is no screenshot.' : `Request failed (${res.status})`, body: null };
  }
  return res.blob();
}

// A file the server builds (a template, a result, an errors list) saved through the browser. It needs the login, so it is fetched with
// the token and handed to a temporary link, never opened by a plain URL.
export async function downloadFile(path, fallbackName = 'download') {
  const token = getToken();
  let res;
  try {
    res = await fetch(`${API_BASE}/api/v1${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  } catch {
    throw { status: 0, message: 'Cannot reach the server. Check your connection and try again.', body: null };
  }
  if (!res.ok) {
    if (res.status === 401 && token) {
      clearToken();
      if (unauthorizedHandler) unauthorizedHandler();
    }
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
