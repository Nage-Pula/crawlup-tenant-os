// AuthStore: the single source of truth for the owner session. It holds the token in memory and mirrors it to localStorage.
// The API client reads AuthStore.getToken() at the moment a request is built, never a copy kept in React state, so a request can not
// go out with a stale token. This file imports nothing from the app (api/client.js and AuthContext both import it).
//
// authStatus is a small state machine:
//   unauthenticated  no session, nothing may call the owner API
//   pending_2fa      the password was right and a second step is open: still no session, still nothing may call the owner API
//   authenticated    a session token is stored; only now may the owner screens and their queries run
// A token found in storage at start counts as authenticated until the server says otherwise (AuthContext verifies it with /auth/me and
// holds the screens back until that answers).

const TOKEN_KEY = 'crawlup_token';

let token = null;
let user = null;
let storageOk = true;
let status = 'unauthenticated';
const listeners = new Set();

function readStorage() {
  if (!storageOk) return null;
  try { return localStorage.getItem(TOKEN_KEY); } catch { storageOk = false; return null; }
}

function writeStorage(value) {
  try {
    if (value === null) localStorage.removeItem(TOKEN_KEY);
    else { localStorage.setItem(TOKEN_KEY, value); storageOk = localStorage.getItem(TOKEN_KEY) === value; }
  } catch { storageOk = false; }
}

function emit() { listeners.forEach((fn) => { try { fn(); } catch { /* a listener must never break the store */ } }); }

// Snapshot for useSyncExternalStore: changes whenever the token, the user or the status changes.
let version = 0;
function bump() { version += 1; emit(); }

token = readStorage();
if (token) status = 'authenticated';

// Another tab signed in again or got a fresh token: follow it, so this tab never keeps sending an older token.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key !== TOKEN_KEY || !e.newValue || e.newValue === token) return;
    token = e.newValue;
    if (status !== 'authenticated') status = 'authenticated';
    bump();
  });
}

export const AuthStore = {
  getToken: () => token,
  getUser: () => user,
  getStatus: () => status,
  getVersion: () => version,

  // The atomic step of a login: the token is stored and the status flips in the same synchronous call. Navigate only after this returns.
  setSession(nextToken, nextUser) {
    token = nextToken;
    user = nextUser || null;
    writeStorage(nextToken);
    status = 'authenticated';
    bump();
  },

  // A new token for the same session (a refresh, a password change): the status and the user stay.
  setToken(nextToken) {
    token = nextToken;
    writeStorage(nextToken);
    if (status !== 'authenticated') status = 'authenticated';
    bump();
  },

  setUser(nextUser) { user = nextUser || null; bump(); },

  // The password was right, a second step is open. There is no session until it is done.
  beginSecondFactor() {
    if (status === 'authenticated') return;
    token = null;
    writeStorage(null);
    status = 'pending_2fa';
    bump();
  },

  clear() {
    token = null;
    user = null;
    writeStorage(null);
    status = 'unauthenticated';
    bump();
  },

  subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
};
