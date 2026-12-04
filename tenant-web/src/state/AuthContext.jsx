import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { clearToken, getToken, setActiveTenancy, setToken, setUnauthorizedHandler } from '../api/client.js';
import { fetchMe } from '../api/auth.js';
import { resetTracker } from '../lib/tracker.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const queryClient = useQueryClient();
  const [token, setTokenState] = useState(() => getToken());
  const [user, setUser] = useState(null);
  // The same phone number signs in as a host too: { host, tenant }, from /auth/me. The app shows an "Open Host Console" link from it.
  const [linked, setLinked] = useState({ host: false, tenant: false });
  const needLinked = useRef(false);
  const [status, setStatus] = useState(() => (getToken() ? 'loading' : 'anonymous'));
  const verified = useRef(null);

  const logout = useCallback(() => {
    clearToken();
    verified.current = null;
    setTokenState(null);
    setUser(null);
    setLinked({ host: false, tenant: false });
    setActiveTenancy(null);
    setStatus('anonymous');
    queryClient.clear();
    resetTracker();
    try { sessionStorage.removeItem('crawlup_tenancy'); } catch { /* ignore */ }
  }, [queryClient]);

  useEffect(() => { setUnauthorizedHandler(logout); return () => setUnauthorizedHandler(null); }, [logout]);

  useEffect(() => {
    if (!token || verified.current === token) return undefined;
    let cancelled = false;
    setStatus('loading');
    fetchMe().then((data) => {
      if (cancelled) return;
      // A host or staff token has no place here: this app is for renters only.
      if (data.user.role !== 'tenant') { clearToken(); setTokenState(null); setStatus('anonymous'); return; }
      verified.current = token;
      setUser(data.user);
      setLinked(data.linked || { host: false, tenant: false });
      setStatus('authenticated');
    }).catch((err) => { if (!cancelled && err.status !== 401) setStatus('error'); });
    return () => { cancelled = true; };
  }, [token]);

  useEffect(() => {
    if (!user || !needLinked.current) return;
    needLinked.current = false;
    fetchMe().then((data) => setLinked(data.linked || { host: false, tenant: false })).catch(() => {});
  }, [user]);

  const signIn = useCallback((result) => {
    needLinked.current = true;
    setToken(result.token);
    verified.current = result.token;
    setUser(result.user);
    setStatus('authenticated');
    setTokenState(result.token);
  }, []);

  const retry = useCallback(() => { const t = getToken(); verified.current = null; setTokenState(null); setTimeout(() => setTokenState(t), 0); }, []);
  const value = useMemo(() => ({ token, user, linked, status, signIn, logout, retry }), [token, user, linked, status, signIn, logout, retry]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
