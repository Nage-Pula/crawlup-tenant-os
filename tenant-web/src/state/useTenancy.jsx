import { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getHome } from '../api/me.js';
import { setActiveTenancy } from '../api/client.js';

const KEY = 'crawlup_tenancy';
const read = () => { try { return sessionStorage.getItem(KEY); } catch { return null; } };
const Ctx = createContext(null);

// The renter's tenancies and the one picked (kept for the tab). Most renters have one: then there is nothing to pick.
// Every screen passes `tenancy` (the public id) to its call, so the server answers for that tenancy only.
export function TenancyProvider({ children }) {
  const [picked, setPicked] = useState(() => { const id = read(); setActiveTenancy(id); return id; });
  const home = useQuery({ queryKey: ['home', picked], queryFn: () => getHome(picked || undefined), retry: 0 });
  const choose = useCallback((id) => { try { sessionStorage.setItem(KEY, id); } catch { /* ignore */ } setActiveTenancy(id); setPicked(id); }, []);
  const data = home.data;
  const value = useMemo(() => ({
    home, data, list: data ? data.tenancies : [], selected: data && data.selected ? data.selected : null,
    tenancy: data && data.selected ? data.selected.public_id : undefined, choose,
  }), [home, data, choose]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useTenancy() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useTenancy must be used inside TenancyProvider');
  return v;
}
