import { useQuery } from '@tanstack/react-query';
import { getAccount } from '../api/account.js';
import { getConfig } from '../api/properties.js';
import { useAuth } from './AuthContext.jsx';

// The UPI id an owner puts in a reminder: the one set on the property, else the account default (only the owner can read that).
// propertyId may be null (the All properties view): then only the account default is used.
export function useUpi(propertyId) {
  const { user } = useAuth();
  const owner = Boolean(user && user.role === 'owner');
  const config = useQuery({ queryKey: ['config', propertyId], queryFn: () => getConfig(propertyId), enabled: Boolean(propertyId) });
  const account = useQuery({ queryKey: ['account'], queryFn: getAccount, enabled: owner });
  const own = config.data && config.data.config ? config.data.config.upi_vpa : null;
  const fallback = account.data && account.data.account ? account.data.account.default_upi_vpa : null;
  return own || fallback || null;
}
