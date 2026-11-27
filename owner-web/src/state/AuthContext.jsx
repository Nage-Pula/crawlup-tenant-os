import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { clearToken, getToken, setToken, setUnauthorizedHandler, request } from '../api/client.js';
import { clearStoredProperty } from './useSelectedProperty.js';
import { pxIdentify, pxReset } from '../lib/px.js';
import { dlog } from '../lib/debug.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const queryClient = useQueryClient();
  const [token, setTokenState] = useState(() => getToken());
  const [user, setUser] = useState(null);
  const [account, setAccount] = useState(null);
  const [support, setSupport] = useState(null);
  const [status, setStatus] = useState(() => (getToken() ? 'loading' : 'anonymous'));
  const verifiedToken = useRef(null);

  const logout = useCallback(() => {
    clearToken();
    clearStoredProperty();
    verifiedToken.current = null;
    setTokenState(null);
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
    if (!token || verifiedToken.current === token) return undefined;
    let cancelled = false;
    setStatus('loading');
    request('GET', '/auth/me')
      .then((data) => {
        if (cancelled) return;
        verifiedToken.current = token;
        setUser(data.user);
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
  }, [token]);

  const signIn = useCallback((result) => {
    setToken(result.token);
    verifiedToken.current = result.token;
    setUser(result.user);
    setAccount(result.account);
    setStatus('authenticated');
    setTokenState(result.token);
    pxIdentify(result.user, result.account);
    dlog('signed in', { role: result.user.role, account: result.account.public_id });
  }, []);

  // After a password change the server returns a new token (the old ones stop working). The user stays signed in on this one.
  const replaceToken = useCallback((nextToken, patchUser) => {
    setToken(nextToken);
    verifiedToken.current = nextToken;
    if (patchUser) setUser((u) => (u ? { ...u, ...patchUser } : u));
    setTokenState(nextToken);
  }, []);

  const retry = useCallback(() => {
    const t = getToken();
    verifiedToken.current = null;
    setTokenState(null);
    setTimeout(() => setTokenState(t), 0);
  }, []);

  const value = useMemo(
    () => ({ token, user, account, support, status, signIn, logout, retry, replaceToken }),
    [token, user, account, support, status, signIn, logout, retry, replaceToken],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
