import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { setUnauthorizedHandler, request } from '../api/client.js';
import { AuthStore } from './authStore.js';
import { clearStoredProperty } from './useSelectedProperty.js';
import { pxIdentify, pxReset } from '../lib/px.js';
import { dlog } from '../lib/debug.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const queryClient = useQueryClient();
  // The token and the authStatus come from AuthStore, the one source of truth. They are never copied into React state.
  useSyncExternalStore(AuthStore.subscribe, AuthStore.getVersion);
  const token = AuthStore.getToken();
  const authStatus = AuthStore.getStatus();
  const hasToken = Boolean(token);
  const [attempt, setAttempt] = useState(0);
  const [user, setUser] = useState(null);
  // The same phone number on the other side (a host who also rents somewhere): { host, tenant }. Set from /auth/me.
  const [linked, setLinked] = useState({ host: false, tenant: false });
  const [account, setAccount] = useState(null);
  const [support, setSupport] = useState(null);
  const [status, setStatus] = useState(() => (AuthStore.getToken() ? 'loading' : 'anonymous'));
  // True once /auth/me answered for the current sign in. A fresh token for the same session (a refresh) does not make it verify again.
  const verified = useRef(false);

  const logout = useCallback(() => {
    AuthStore.clear();
    clearStoredProperty();
    verified.current = false;
    setUser(null);
    setAccount(null);
    setSupport(null);
    setStatus('anonymous');
    queryClient.clear();
    pxReset();
    dlog('signed out');
  }, [queryClient]);

  useEffect(() => {
    setUnauthorizedHandler(logout);
    return () => setUnauthorizedHandler(null);
  }, [logout]);

  useEffect(() => {
    if (!hasToken || verified.current) return undefined;
    let cancelled = false;
    setStatus('loading');
    request('GET', '/auth/me')
      .then((data) => {
        if (cancelled) return;
        verified.current = true;
        AuthStore.setUser(data.user);
        setUser(data.user);
        setLinked(data.linked || { host: false, tenant: false });
        setAccount(data.account);
        setSupport(data.support_session || null);
        setStatus('authenticated');
        if (!data.support_session) pxIdentify(data.user, data.account);
        dlog('session verified', { role: data.user.role, account: data.account.public_id });
      })
      .catch((err) => {
        if (cancelled) return;
        if (err.status === 401) return;
        setStatus('error');
      });
    return () => {
      cancelled = true;
    };
  }, [hasToken, attempt]);

  // A fresh sign in does not call /auth/me (the login answer has the user), so the link to the other side is fetched once, right after it.
  const needLinked = useRef(false);
  useEffect(() => {
    if (!user || !needLinked.current) return;
    needLinked.current = false;
    request('GET', '/auth/me').then((data) => setLinked(data.linked || { host: false, tenant: false })).catch(() => {});
  }, [user]);

  const signIn = useCallback((result) => {
    // Atomic: the token is stored and authStatus flips first, synchronously. Only then does the rest of the app learn about the session
    // (and only then does Login navigate), so no screen can ask the API before the token is in place.
    AuthStore.setSession(result.token, result.user);
    verified.current = true;
    needLinked.current = true;
    setLinked({ host: false, tenant: false });
    setUser(result.user);
    setAccount(result.account);
    setStatus('authenticated');
    pxIdentify(result.user, result.account);
    dlog('signed in', { role: result.user.role, account: result.account.public_id });
  }, []);

  // After a password change the server returns a new token (the old ones stop working). The user stays signed in on this one.
  const replaceToken = useCallback((nextToken, patchUser) => {
    AuthStore.setToken(nextToken);
    if (patchUser) setUser((u) => (u ? { ...u, ...patchUser } : u));
  }, []);

  // The password was right and a second step is open: no session yet, so authStatus is pending_2fa and nothing may call the owner API.
  const beginSecondFactor = useCallback(() => AuthStore.beginSecondFactor(), []);
  const cancelSecondFactor = useCallback(() => { if (AuthStore.getStatus() === 'pending_2fa') AuthStore.clear(); }, []);

  const retry = useCallback(() => {
    verified.current = false;
    setAttempt((n) => n + 1);
  }, []);

  const value = useMemo(
    () => ({ token, authStatus, user, linked, account, support, status, signIn, logout, retry, replaceToken, beginSecondFactor, cancelSecondFactor }),
    [token, authStatus, user, linked, account, support, status, signIn, logout, retry, replaceToken, beginSecondFactor, cancelSecondFactor],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
