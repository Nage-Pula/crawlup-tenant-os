import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

// A tiny History API router. Real paths (no hash) so every page can be crawled, with no extra dependency.
const Ctx = createContext({ path: '/', navigate: () => {} });

const clean = (p) => { const x = (p || '/').toLowerCase().replace(/\/+$/, ''); return x === '' ? '/' : x; };

export function RouterProvider({ children }) {
  const [loc, setLoc] = useState(() => ({ path: clean(window.location.pathname), hash: window.location.hash }));

  useEffect(() => {
    // Old links of the form /#/privacy keep working: send them to the new path.
    const legacy = { '#/privacy': '/privacy-policy', '#/terms': '/terms' }[window.location.hash];
    if (legacy) { window.history.replaceState(null, '', legacy); setLoc({ path: legacy, hash: '' }); }
    const on = () => setLoc({ path: clean(window.location.pathname), hash: window.location.hash });
    window.addEventListener('popstate', on);
    return () => window.removeEventListener('popstate', on);
  }, []);

  const navigate = useCallback((to, replace = false) => {
    const u = new URL(to, window.location.origin);
    window.history[replace ? 'replaceState' : 'pushState'](null, '', u.pathname + u.search + u.hash);
    setLoc({ path: clean(u.pathname), hash: u.hash });
  }, []);

  // After every navigation: scroll to the anchor if there is one, else to the top. The short delay lets a lazy page render first.
  useEffect(() => {
    const t = window.setTimeout(() => {
      const target = loc.hash ? document.getElementById(loc.hash.slice(1)) : null;
      if (target) target.scrollIntoView(); else window.scrollTo(0, 0);
    }, 60);
    return () => window.clearTimeout(t);
  }, [loc]);

  const value = useMemo(() => ({ path: loc.path, navigate }), [loc.path, navigate]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useRoute = () => useContext(Ctx);

// An internal link. Plain clicks navigate without a reload, modified clicks (new tab) work as normal.
export function Link({ to, onClick, children, ...rest }) {
  const { navigate } = useRoute();
  // A full address (the app at tenant.crawlup.in) is an ordinary link that leaves the site.
  if (/^https?:\/\//.test(to)) return <a href={to} onClick={onClick} {...rest}>{children}</a>;
  const handle = (e) => {
    if (onClick) onClick(e);
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigate(to);
  };
  return <a href={to} onClick={handle} {...rest}>{children}</a>;
}
